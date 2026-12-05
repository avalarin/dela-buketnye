package main

import (
	"database/sql"
	"encoding/json"
	"errors"
)

func (c commerceTx) allocate(item component, reason string) (saleLine, error) {
	if item.ProductID <= 0 || !validQuantity(item.Quantity) || len(item.Batches) > 100 {
		return saleLine{}, invalid("Укажите товар, количество и партии")
	}
	line := saleLine{ProductID: item.ProductID, Quantity: item.Quantity}
	err := c.tx.QueryRowContext(c.ctx, `SELECT name,retail FROM products WHERE id=$1`, item.ProductID).
		Scan(&line.Name, &line.Price)
	if err != nil {
		return saleLine{}, err
	}

	rows, err := c.tx.QueryContext(c.ctx, `SELECT b.id,b.remaining,l.cost
 FROM batches b JOIN receipts r ON r.id=b.receipt_id JOIN receipt_lines l
 ON l.receipt_id=b.receipt_id AND l.product_id=b.product_id
 WHERE b.product_id=$1 AND b.remaining>0 ORDER BY r.received,b.id`, item.ProductID)
	if err != nil {
		return saleLine{}, err
	}
	type available struct{ id, remaining, cost int64 }
	var ordered []available
	byID := make(map[int64]available)
	for rows.Next() {
		var batch available
		if err := rows.Scan(&batch.id, &batch.remaining, &batch.cost); err != nil {
			rows.Close()
			return saleLine{}, err
		}
		ordered = append(ordered, batch)
		byID[batch.id] = batch
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return saleLine{}, err
	}

	choices := item.Batches
	if len(choices) == 0 {
		needed := item.Quantity
		for _, batch := range ordered {
			quantity := min(needed, batch.remaining)
			choices = append(choices, batchChoice{batch.id, quantity})
			needed -= quantity
			if needed == 0 {
				break
			}
		}
	}
	remaining := item.Quantity
	seen := make(map[int64]bool)
	for _, choice := range choices {
		if !validQuantity(choice.Quantity) || choice.Quantity > remaining || seen[choice.BatchID] {
			return saleLine{}, invalid("Проверьте распределение количества по партиям")
		}
		batch, ok := byID[choice.BatchID]
		if !ok || batch.remaining < choice.Quantity {
			return saleLine{}, conflict("В выбранной партии недостаточно товара")
		}
		if err := c.moveBatch(choice.BatchID, -choice.Quantity, reason); err != nil {
			return saleLine{}, err
		}
		line.Allocations = append(line.Allocations, allocation{choice, item.ProductID, line.Name, batch.cost, line.Price})
		line.Cost += batch.cost * choice.Quantity
		seen[choice.BatchID] = true
		remaining -= choice.Quantity
	}
	if remaining != 0 {
		return saleLine{}, conflict("Партии не покрывают нужное количество")
	}
	return line, nil
}

func (c commerceTx) moveBatch(id, quantity int64, reason string) error {
	result, err := c.tx.ExecContext(c.ctx, `UPDATE batches SET remaining=remaining+$2::integer
 WHERE id=$1 AND remaining::bigint+$2::integer BETWEEN 0 AND 2147483647`, id, quantity)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return conflict("Остаток партии изменился. Проверьте количество")
	}
	_, err = c.tx.ExecContext(c.ctx, `INSERT INTO stock_movements(batch_id,quantity,reason,author_id,commerce_id)
 VALUES($1,$2,$3,$4,$5)`, id, quantity, reason, c.author.ID, c.key)
	return err
}

func (c commerceTx) moveBouquet(id, quantity int64, reason string) error {
	_, err := c.tx.ExecContext(c.ctx, `INSERT INTO bouquet_movements(bouquet_id,quantity,reason,author_id,request_id)
 VALUES($1,$2,$3,$4,$5)`, id, quantity, reason, c.author.ID, c.key)
	return err
}

func (c commerceTx) assemble(input assemblyInput, direct bool) (saleLine, error) {
	name, err := validateAssembly(input)
	if err != nil {
		return saleLine{}, err
	}
	if input.Price != nil && !validCommercePrice(*input.Price) {
		return saleLine{}, invalid("Проверьте цену букета")
	}
	var parts []allocation
	recommendation := input.Fee
	line := saleLine{Name: name, Quantity: 1}
	for _, item := range input.Components {
		if item.UnitPrice != nil && !validCommercePrice(*item.UnitPrice) {
			return saleLine{}, invalid("Проверьте цену компонента")
		}
		part, err := c.allocate(item.component, "assembly")
		if err != nil {
			return saleLine{}, err
		}
		parts = append(parts, part.Allocations...)
		unitPrice := part.Price
		if item.UnitPrice != nil {
			unitPrice = *item.UnitPrice
		}
		recommendation += unitPrice * part.Quantity
		line.Cost += part.Cost
	}
	if input.Recommendation != nil && *input.Recommendation != recommendation {
		return saleLine{}, conflict("Цены компонентов изменились. Сверьте актуальную рекомендацию")
	}
	line.Price = recommendation
	if input.Price != nil {
		line.Price = *input.Price
	}
	data, err := json.Marshal(parts)
	if err != nil {
		return saleLine{}, err
	}
	status := "display"
	if direct {
		status = "sold"
	}
	err = c.tx.QueryRowContext(c.ctx, `INSERT INTO bouquets(recipe_id,name,price,cost,fee,recommendation,components,status,author_id)
 VALUES(nullif($1,0),$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, input.RecipeID, name, line.Price, line.Cost, input.Fee, recommendation, data, status, c.author.ID).Scan(&line.BouquetID)
	if err != nil {
		return saleLine{}, err
	}
	if err := c.moveBouquet(line.BouquetID, 1, "assembly"); err != nil {
		return saleLine{}, err
	}
	if direct {
		err = c.moveBouquet(line.BouquetID, -1, "sale")
	}
	line.Allocations = parts
	return line, err
}

func (c commerceTx) sellBouquet(id int64) (saleLine, error) {
	line := saleLine{BouquetID: id, Quantity: 1}
	var components []byte
	err := c.tx.QueryRowContext(c.ctx, `UPDATE bouquets SET status='sold' WHERE id=$1 AND status='display'
 RETURNING name,price,cost,components`, id).Scan(&line.Name, &line.Price, &line.Cost, &components)
	if err != nil {
		return saleLine{}, bouquetConflict(err)
	}
	if err := json.Unmarshal(components, &line.Allocations); err != nil {
		return saleLine{}, err
	}
	return line, c.moveBouquet(id, -1, "sale")
}

func (c commerceTx) resolveBouquet(id int64, expected string, choice disposition) error {
	next, reason := "", ""
	switch choice.Outcome {
	case "display":
		if expected != "sold" {
			return invalid("Выберите разбор или списание")
		}
		next, reason = "display", "return"
	case "dismantle":
		next, reason = "dismantled", "dismantle"
	case "discard":
		next, reason = "discarded", "bouquet_loss"
	default:
		return invalid("Укажите, что сделать с букетом")
	}
	if choice.Outcome != "dismantle" && len(choice.Salvage) > 0 {
		return invalid("Пригодные компоненты указываются при разборе")
	}
	var data []byte
	err := c.tx.QueryRowContext(c.ctx, `UPDATE bouquets SET status=$3 WHERE id=$1 AND status=$2 RETURNING components`, id, expected, next).Scan(&data)
	if err != nil {
		return bouquetConflict(err)
	}
	if expected == "sold" {
		if err := c.moveBouquet(id, 1, "return"); err != nil {
			return err
		}
	}
	if next != "display" {
		if err := c.moveBouquet(id, -1, reason); err != nil {
			return err
		}
	}
	if next != "dismantled" {
		return nil
	}
	var parts []allocation
	if err := json.Unmarshal(data, &parts); err != nil {
		return err
	}
	salvage := make(map[int64]int64)
	for _, item := range choice.Salvage {
		if !validQuantity(item.Quantity) || item.BatchID <= 0 || salvage[item.BatchID] != 0 {
			return invalid("Проверьте количество пригодных компонентов")
		}
		salvage[item.BatchID] = item.Quantity
	}
	for _, part := range parts {
		usable := salvage[part.BatchID]
		if usable > part.Quantity {
			return invalid("Пригодных компонентов больше, чем было в букете")
		}
		delete(salvage, part.BatchID)
		if err := c.moveBatch(part.BatchID, part.Quantity, "dismantle"); err != nil {
			return err
		}
		if unusable := part.Quantity - usable; unusable > 0 {
			if err := c.moveBatch(part.BatchID, -unusable, "bouquet_loss"); err != nil {
				return err
			}
		}
	}
	if len(salvage) > 0 {
		return invalid("В букете нет выбранной партии")
	}
	return nil
}

func bouquetConflict(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return conflict("Букет уже недоступен для этой операции")
	}
	return err
}
