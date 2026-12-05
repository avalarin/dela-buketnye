package main

import (
	"database/sql"
	"encoding/json"
	"math/big"
	"strings"
	"unicode/utf8"
)

func (c commerceTx) sellLines(choices []saleChoice) ([]saleLine, int64, int64, error) {
	if len(choices) > 40 {
		return nil, 0, 0, invalid("В продаже может быть до 40 позиций")
	}
	lines := make([]saleLine, 0, len(choices))
	var total, cost int64
	for _, choice := range choices {
		if choice.UnitPrice != nil && (*choice.UnitPrice < 0 || *choice.UnitPrice > maxCommerceTotal) {
			return nil, 0, 0, invalid("Проверьте цену за единицу")
		}
		var line saleLine
		var err error
		switch {
		case choice.Assembly != nil && choice.BouquetID == 0 && choice.ProductID == 0 && choice.Quantity == 1 && len(choice.Batches) == 0:
			line, err = c.assemble(*choice.Assembly, true)
		case choice.BouquetID > 0 && choice.Assembly == nil && choice.ProductID == 0 && choice.Quantity == 1 && len(choice.Batches) == 0:
			line, err = c.sellBouquet(choice.BouquetID)
		case choice.Assembly == nil && choice.BouquetID == 0:
			line, err = c.allocate(choice.component, "sale")
		default:
			err = invalid("Проверьте позиции продажи")
		}
		if err != nil {
			return nil, 0, 0, err
		}
		if choice.UnitPrice != nil {
			line.Price = *choice.UnitPrice
		}
		if line.Price > (maxCommerceTotal-total)/line.Quantity {
			return nil, 0, 0, invalid("Сумма продажи слишком велика")
		}
		total += line.Price * line.Quantity
		cost += line.Cost
		if cost > maxCommerceTotal {
			return nil, 0, 0, invalid("Сумма продажи слишком велика")
		}
		lines = append(lines, line)
	}
	return lines, total, cost, nil
}

func (c commerceTx) sell(input commerceInput) (int64, error) {
	if !validPayment(input.Payment) || len(input.Lines) == 0 {
		return 0, invalid("Добавьте позиции и выберите способ оплаты")
	}
	lines, total, cost, err := c.sellLines(input.Lines)
	if err != nil {
		return 0, err
	}
	if input.Total != nil && *input.Total != total {
		return 0, conflict("Цены изменились. Сверьте актуальный итог продажи")
	}
	data, err := json.Marshal(lines)
	if err != nil {
		return 0, err
	}
	var settings loyaltySettings
	if input.ClientID < 0 || input.BonusSpend < 0 || (input.ClientID == 0 && input.BonusSpend != 0) {
		return 0, invalid("Выберите клиента и укажите неотрицательное число бонусов")
	}
	if input.ClientID != 0 {
		var exists bool
		if err := c.tx.QueryRowContext(c.ctx, `SELECT EXISTS(SELECT 1 FROM clients WHERE id=$1)`, input.ClientID).Scan(&exists); err != nil {
			return 0, err
		}
		if !exists {
			return 0, sql.ErrNoRows
		}
		settings, err = c.loyaltySettings()
		if err != nil {
			return 0, err
		}
		if input.BonusSpend > prorate(total, settings.SpendPercent, 10000) {
			return 0, invalid("Превышен лимит оплаты бонусами")
		}
		if err := c.expireBonuses(); err != nil {
			return 0, err
		}
	}
	earned := prorate(total-input.BonusSpend*100, settings.EarnPercent, 10000)
	var id int64
	err = c.tx.QueryRowContext(c.ctx, `INSERT INTO sales(payment,total,cost,lines,author_id,client_id,bonus_spent,bonus_earned,bonus_remaining,earned_remaining,earn_percent)
 VALUES($1,$2,$3,$4,$5,nullif($6::bigint,0),$7,$8,$7,$8,$9) RETURNING id`, input.Payment, total, cost, data, c.author.ID, input.ClientID, input.BonusSpend, earned, settings.EarnPercent).Scan(&id)
	if err != nil || input.ClientID == 0 {
		return id, err
	}
	if input.BonusSpend > 0 {
		if err := c.debitBonuses(input.ClientID, id, input.BonusSpend); err != nil {
			return 0, err
		}
	}
	return id, c.earnBonuses(input.ClientID, id, earned, settings.ExpiryDays, "earn")
}

type saleEvent struct {
	BonusRestored    int64          `json:"bonus_restored,omitempty"`
	CashRefund       *int64         `json:"cash_refund,omitempty"`
	BonusEarnedDelta int64          `json:"bonus_earned_delta,omitempty"`
	Comment          string         `json:"comment,omitempty"`
	PreviousPayment  string         `json:"previous_payment,omitempty"`
	Payment          string         `json:"payment,omitempty"`
	Returns          []returnChoice `json:"returns,omitempty"`
	Added            []saleLine     `json:"added,omitempty"`
	Refund           int64          `json:"refund"`
	ReturnedCost     int64          `json:"returned_cost"`
	PreviousTotal    int64          `json:"previous_total"`
	Total            int64          `json:"total"`
}

func (c commerceTx) changeSale(id int64, kind string, input commerceInput) error {
	var version int
	var payment string
	var data []byte
	var discount, client, spent, earned, rate int64
	err := c.tx.QueryRowContext(c.ctx, `SELECT version,payment,lines,discount,coalesce(client_id,0),bonus_remaining,earned_remaining,earn_percent FROM sales WHERE id=$1 FOR UPDATE`, id).
		Scan(&version, &payment, &data, &discount, &client, &spent, &earned, &rate)
	if err != nil {
		return err
	}
	if input.Version != version {
		return conflict("Продажа изменилась. Откройте актуальную запись")
	}
	var lines []saleLine
	if err := json.Unmarshal(data, &lines); err != nil {
		return err
	}

	var gross int64
	var units int64
	for _, line := range lines {
		gross += (line.Quantity - line.Returned) * line.Price
		units += line.Quantity - line.Returned
	}
	previous := gross - discount
	event := saleEvent{PreviousTotal: previous, Total: previous}
	switch kind {
	case "payment":
		if !validPayment(input.Payment) || input.Payment == payment {
			return invalid("Выберите другой способ оплаты")
		}
		event.PreviousPayment, event.Payment = payment, input.Payment
		payment = input.Payment
	case "return", "adjustment":
		event.Comment = strings.TrimSpace(input.Comment)
		if utf8.RuneCountInString(event.Comment) > 1000 {
			return invalid("Комментарий должен содержать до 1000 символов")
		}
		if kind == "adjustment" && event.Comment == "" {
			return invalid("Укажите причину корректировки")
		}
		if kind == "return" && (len(input.Returns) == 0 || units == 0) {
			return invalid("Выберите позиции для возврата")
		}
		event.Returns = input.Returns
		var returnedGross, returnedUnits int64
		seen := make(map[int]bool)
		for _, choice := range input.Returns {
			if choice.Line < 1 || choice.Line > len(lines) || seen[choice.Line] || !validQuantity(choice.Quantity) {
				return invalid("Проверьте позиции и количества возврата")
			}
			line := &lines[choice.Line-1]
			if choice.Quantity > line.Quantity-line.Returned {
				return conflict("Количество превышает доступное для возврата")
			}
			if line.BouquetID != 0 {
				if err := c.resolveBouquet(line.BouquetID, "sold", choice.disposition); err != nil {
					return err
				}
				event.ReturnedCost += line.Cost
			} else {
				if choice.Outcome != "" || len(choice.Salvage) > 0 {
					return invalid("Решение о разборе применяется только к букетам")
				}
				cost, err := c.returnProduct(*line, choice.Quantity)
				if err != nil {
					return err
				}
				event.ReturnedCost += cost
			}
			line.Returned += choice.Quantity
			returnedGross += choice.Quantity * line.Price
			returnedUnits += choice.Quantity
			seen[choice.Line] = true
		}
		if kind == "return" && input.Full && returnedUnits != units {
			return invalid("Для полного возврата выберите все оставшиеся позиции")
		}
		if returnedUnits == units {
			event.Refund = previous
		} else if gross > 0 {
			event.Refund = prorate(previous, returnedGross, gross)
		} else {
			event.Refund = prorate(previous, returnedUnits, units)
		}
		if client != 0 {
			if err := c.expireBonuses(); err != nil {
				return err
			}
			settings, err := c.loyaltySettings()
			if err != nil {
				return err
			}
			restored, canceled := bonusReturn(spent, earned, event.Refund, previous, returnedUnits, units)
			if restored*100 > event.Refund {
				event.Refund = restored * 100
			}
			event.BonusRestored = restored
			cash := event.Refund - restored*100
			event.CashRefund = &cash
			event.BonusEarnedDelta = -canceled
			if err := c.restoreBonuses(client, id, restored, settings.ExpiryDays != nil); err != nil {
				return err
			}
			if err := c.reverseBonuses(client, id, canceled); err != nil {
				return err
			}
			spent -= restored
			earned -= canceled
		}
		gross -= returnedGross
		event.Total = previous - event.Refund
		if kind == "adjustment" {
			added, newGross, _, err := c.sellLines(input.Lines)
			if err != nil {
				return err
			}
			event.Added = added
			lines = append(lines, added...)
			gross += newGross
			event.Total += newGross
			beforeAdjustment := event.Total - newGross
			if input.Total != nil {
				event.Total = *input.Total
			}
			if len(input.Returns) == 0 && len(added) == 0 && event.Total == previous {
				return invalid("Измените состав или сумму продажи")
			}
			if len(lines) > 400 || gross > maxCommerceTotal || event.Total < 0 || event.Total > maxCommerceTotal ||
				(units-returnedUnits+countUnits(added) == 0 && event.Total != 0) {
				return invalid("Проверьте итог корректировки и количество позиций")
			}
			if client != 0 && event.Total != beforeAdjustment {
				settings, err := c.loyaltySettings()
				if err != nil {
					return err
				}
				extraRestore := max(int64(0), spent-event.Total/100)
				if err := c.restoreBonuses(client, id, extraRestore, settings.ExpiryDays != nil); err != nil {
					return err
				}
				spent -= extraRestore
				event.BonusRestored += extraRestore
				nextEarned := prorate(event.Total-spent*100, rate, 10000)
				change := nextEarned - earned
				if change > 0 {
					err = c.earnBonuses(client, id, change, settings.ExpiryDays, "adjust_earn")
				} else {
					err = c.reverseBonuses(client, id, -change)
				}
				if err != nil {
					return err
				}
				earned = nextEarned
				event.BonusEarnedDelta += change
			}
		}
		discount = gross - event.Total
	}
	updated, err := json.Marshal(lines)
	if err != nil {
		return err
	}
	details, err := json.Marshal(event)
	if err != nil {
		return err
	}
	if _, err := c.tx.ExecContext(c.ctx, `UPDATE sales SET lines=$2,payment=$3,discount=$4,bonus_remaining=$5,earned_remaining=$6,version=version+1 WHERE id=$1`,
		id, updated, payment, discount, spent, earned); err != nil {
		return err
	}
	_, err = c.tx.ExecContext(c.ctx, `INSERT INTO sale_events(sale_id,request_id,kind,author_id,delta,details)
 VALUES($1,$2,$3,$4,$5,$6)`, id, c.key, kind, c.author.ID, event.Total-event.PreviousTotal, details)
	return err
}

func countUnits(lines []saleLine) int64 {
	var count int64
	for _, line := range lines {
		count += line.Quantity
	}
	return count
}

func prorate(amount, numerator, denominator int64) int64 {
	if denominator == 0 {
		return 0
	}
	value := new(big.Int).Mul(big.NewInt(amount), big.NewInt(numerator))
	return value.Quo(value, big.NewInt(denominator)).Int64()
}

func (c commerceTx) returnProduct(line saleLine, quantity int64) (int64, error) {
	skip := line.Returned
	var cost int64
	for i := len(line.Allocations) - 1; i >= 0 && quantity > 0; i-- {
		part := line.Allocations[i]
		skipped := min(skip, part.Quantity)
		skip -= skipped
		restored := min(quantity, part.Quantity-skipped)
		if restored == 0 {
			continue
		}
		if err := c.moveBatch(part.BatchID, restored, "return"); err != nil {
			return 0, err
		}
		cost += restored * part.Cost
		quantity -= restored
	}
	return cost, nil
}

func bonusReturn(spent, earned, refund, total, returnedUnits, units int64) (int64, int64) {
	if returnedUnits == units {
		return spent, earned
	}
	if total == 0 {
		return 0, prorate(earned, returnedUnits, units)
	}
	restored := prorate(spent, refund, total)
	// Keep the outstanding bonus tender within the value of the remaining sale.
	restored = max(restored, spent-(total-refund)/100)
	return restored, prorate(earned, refund, total)
}
