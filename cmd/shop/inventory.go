package main

import (
	"compress/gzip"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

func (s *server) inventoryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/inventory", s.authorize("admin", s.inventorySheet))
	mux.HandleFunc("POST /api/inventory", s.authorize("admin", s.postInventory))
}

// One statement provides a consistent count, last cost and movement version for every product.
func (s *server) inventorySheet(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `WITH lots AS (
 SELECT b.id,b.product_id,b.remaining,rl.cost,r.received FROM batches b JOIN receipts r ON r.id=b.receipt_id
 JOIN receipt_lines rl ON rl.receipt_id=b.receipt_id AND rl.product_id=b.product_id),
 versions AS (SELECT b.product_id,count(*) AS version FROM batches b JOIN stock_movements m ON m.batch_id=b.id GROUP BY b.product_id),
 goods AS (SELECT p.id,p.name,p.category,c.name AS category_name,p.photo_key,ph.revision AS photo_revision,coalesce(v.version,0) AS version,
 (SELECT l.cost FROM lots l WHERE l.product_id=p.id ORDER BY l.received DESC,l.id DESC LIMIT 1) AS last_cost,
 coalesce((SELECT jsonb_agg(to_jsonb(l)-'product_id' ORDER BY l.received,l.id) FROM lots l WHERE l.product_id=p.id AND l.remaining>0),'[]') AS lots
 FROM products p JOIN product_categories c ON c.id=p.category LEFT JOIN product_photos ph ON ph.product_id=p.id LEFT JOIN versions v ON v.product_id=p.id)
 SELECT jsonb_build_object('today',(now() AT TIME ZONE (SELECT timezone FROM shop WHERE singleton))::date,
 'products',coalesce((SELECT jsonb_agg(goods ORDER BY name,id) FROM goods),'[]'),
 'categories',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id) FROM product_categories),'[]'))`)
}

type invLine struct {
	Batch    int64  `json:"batch_id"`
	Quantity *int64 `json:"quantity"`
	Cost     *int64 `json:"cost"`
	Date     string `json:"received,omitempty"`
}
type invItem struct {
	Product int64     `json:"product_id"`
	Version *int64    `json:"version"`
	Lines   []invLine `json:"lines"`
}
type invInput struct {
	RequestID string    `json:"request_id"`
	Reason    string    `json:"reason"`
	Items     []invItem `json:"items"`
}

// Limit both the transport body and its decompressed JSON representation.
func readInventory(w http.ResponseWriter, r *http.Request, in *invInput) bool {
	switch r.Header.Get("Content-Encoding") {
	case "", "identity":
	case "gzip":
		zipped, err := gzip.NewReader(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil {
			fail(w, 400, "Не удалось прочитать данные инвентаризации")
			return false
		}
		defer zipped.Close()
		r.Body = zipped
	default:
		fail(w, 415, "Неподдерживаемый формат данных")
		return false
	}
	return readLimit(w, r, in, 1<<20)
}

func (s *server) postInventory(w http.ResponseWriter, r *http.Request, u user) {
	var in invInput
	if !readInventory(w, r, &in) {
		return
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if !requestUUID.MatchString(in.RequestID) || in.Reason == "" || strings.ContainsRune(in.Reason, 0) || utf8.RuneCountInString(in.Reason) > 1000 || len(in.Items) == 0 {
		fail(w, 400, "Укажите изменения и обоснование до 1000 символов")
		return
	}
	sort.Slice(in.Items, func(i, j int) bool { return in.Items[i].Product < in.Items[j].Product })
	for i, item := range in.Items {
		if item.Product <= 0 || item.Version == nil || *item.Version < 0 || len(item.Lines) == 0 || (i > 0 && in.Items[i-1].Product == item.Product) {
			fail(w, 400, "Проверьте товары и исходные остатки")
			return
		}
		seen := map[int64]bool{}
		for _, l := range item.Lines {
			if l.Batch < 0 || l.Quantity == nil || *l.Quantity < 0 || *l.Quantity > 1000000 || l.Cost == nil || *l.Cost < 0 || *l.Cost > maxPrice || seen[l.Batch] {
				fail(w, 400, "Проверьте партии, количество и закупочные цены")
				return
			}
			if l.Batch == 0 {
				dt, err := time.Parse("2006-01-02", l.Date)
				if *l.Quantity == 0 || err != nil || dt.Year() < 1 {
					fail(w, 400, "Укажите дату и положительное количество для новой партии")
					return
				}
			} else {
				seen[l.Batch] = true
				if l.Date != "" {
					fail(w, 400, "Дата существующей партии не меняется")
					return
				}
			}
		}
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	c := commerceTx{ctx: ctx, tx: tx, author: u}
	id, err := c.applyInventory(in)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		commerceFailure(w, err)
		return
	}
	reply(w, 200, map[string]int64{"id": id})
}

func (c commerceTx) applyInventory(in invInput) (int64, error) {
	if err := c.lockCommerce(); err != nil {
		return 0, err
	}
	payload, err := json.Marshal(in.Items)
	if err != nil {
		return 0, err
	}
	var id int64
	var same bool
	err = c.tx.QueryRowContext(c.ctx, `SELECT id,author_id=$2 AND reason=$3 AND payload=$4::jsonb FROM inventory_checks WHERE request_id=$1`, in.RequestID, c.author.ID, in.Reason, payload).Scan(&id, &same)
	if err == nil {
		if !same {
			return 0, conflict("Номер инвентаризации уже использован с другими данными")
		}
		return id, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	err = c.tx.QueryRowContext(c.ctx, `INSERT INTO inventory_checks(request_id,author_id,reason,payload) VALUES($1,$2,$3,$4) RETURNING id`, in.RequestID, c.author.ID, in.Reason, payload).Scan(&id)
	if err != nil {
		return 0, err
	}
	var today string
	if err = c.tx.QueryRowContext(c.ctx, `SELECT (now() AT TIME ZONE timezone)::date::text FROM shop WHERE singleton`).Scan(&today); err != nil {
		return 0, err
	}
	// Match receipt posting lock order. Lock batches before checking movement counts to include in-flight writeoffs.
	for _, it := range in.Items {
		var name string
		var retail, version int64
		if err = c.tx.QueryRowContext(c.ctx, "SELECT name,retail FROM products WHERE id=$1 FOR UPDATE", it.Product).Scan(&name, &retail); err != nil {
			return 0, err
		}
		if _, err = c.tx.ExecContext(c.ctx, "SELECT id FROM batches WHERE product_id=$1 ORDER BY id FOR UPDATE", it.Product); err != nil {
			return 0, err
		}
		if err = c.tx.QueryRowContext(c.ctx, `SELECT count(*) FROM stock_movements m JOIN batches b ON b.id=m.batch_id WHERE b.product_id=$1`, it.Product).Scan(&version); err != nil {
			return 0, err
		}
		if version != *it.Version {
			return 0, conflict(fmt.Sprintf("Остатки товара «%s» изменились. Обновите данные и пересчитайте его ещё раз", name))
		}
		for _, line := range it.Lines {
			qty, cost := *line.Quantity, *line.Cost
			if line.Batch == 0 {
				if err = c.inventoryLot(id, it.Product, retail, qty, cost, line.Date, "inventory_surplus", in.Reason); err != nil {
					return 0, err
				}
				continue
			}
			var old, oldCost int64
			var date string
			err = c.tx.QueryRowContext(c.ctx, `SELECT b.remaining,l.cost,r.received::text FROM batches b JOIN receipts r ON r.id=b.receipt_id JOIN receipt_lines l ON l.receipt_id=b.receipt_id AND l.product_id=b.product_id WHERE b.id=$1 AND b.product_id=$2`, line.Batch, it.Product).Scan(&old, &oldCost, &date)
			if err != nil {
				return 0, err
			}
			if old == 0 || old == qty && oldCost == cost {
				return 0, invalid("В строке нет изменений или партия исчерпана")
			}
			keep := min(old, qty)
			if qty < old {
				if err = c.inventoryMove(id, line.Batch, qty-old, "inventory_shortage", in.Reason); err != nil {
					return 0, err
				}
			}
			if keep > 0 && oldCost != cost {
				if err = c.inventoryMove(id, line.Batch, -keep, "inventory_revalue_out", in.Reason); err != nil {
					return 0, err
				}
				if err = c.inventoryLot(id, it.Product, retail, keep, cost, date, "inventory_revalue_in", in.Reason); err != nil {
					return 0, err
				}
				keep = 0
			}
			if _, err = c.tx.ExecContext(c.ctx, "UPDATE batches SET remaining=$2 WHERE id=$1", line.Batch, keep); err != nil {
				return 0, err
			}
			if qty > old {
				if err = c.inventoryLot(id, it.Product, retail, qty-old, cost, today, "inventory_surplus", in.Reason); err != nil {
					return 0, err
				}
			}
		}
	}
	return id, nil
}

func (c commerceTx) inventoryMove(doc, batch, delta int64, kind, reason string) error {
	_, err := c.tx.ExecContext(c.ctx, `INSERT INTO stock_movements(batch_id,quantity,reason,comment,author_id,inventory_id) VALUES($1,$2,$3,$4,$5,$6)`, batch, delta, kind, reason, c.author.ID, doc)
	return err
}
func (c commerceTx) inventoryLot(doc, product, retail, qty, cost int64, date, kind, reason string) error {
	var receipt, batch int64
	ref := fmt.Sprintf("Инвентаризация №%d", doc)
	if kind == "inventory_revalue_in" {
		ref += " · переоценка"
	} else {
		ref += " · излишек"
	}
	err := c.tx.QueryRowContext(c.ctx, `INSERT INTO receipts(reference,received,created_by,posted_by,posted_at) VALUES($1,$2,$3,$3,now()) RETURNING id`, ref, date, c.author.ID).Scan(&receipt)
	if err != nil {
		return err
	}
	_, err = c.tx.ExecContext(c.ctx, `INSERT INTO receipt_lines(receipt_id,product_id,quantity,cost,retail,previous_retail,keep_price) VALUES($1,$2,$3,$4,$5,$5,true)`, receipt, product, qty, cost, retail)
	if err != nil {
		return err
	}
	err = c.tx.QueryRowContext(c.ctx, `INSERT INTO batches(receipt_id,product_id,remaining) VALUES($1,$2,$3) RETURNING id`, receipt, product, qty).Scan(&batch)
	if err != nil {
		return err
	}
	return c.inventoryMove(doc, batch, qty, kind, reason)
}
