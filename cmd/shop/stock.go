package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

const maxPrice = 10_000_000_000 // hundredths of a tenge

var decimalMarkup = regexp.MustCompile(`^-?[0-9]{1,5}(\.[0-9]{1,4})?$`)
var requestUUID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

func validMarkup(value string) bool {
	if !decimalMarkup.MatchString(value) {
		return false
	}
	markup, err := strconv.ParseFloat(value, 64)
	return err == nil && markup >= -100 && markup <= 10000
}

func (s *server) stockTimezone(w http.ResponseWriter, r *http.Request, _ user) {
	var timezone string
	if err := s.db.QueryRowContext(r.Context(), "SELECT timezone FROM shop WHERE singleton").Scan(&timezone); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, map[string]string{"timezone": timezone})
}

func (s *server) stockRoutes(mux *http.ServeMux) {
	s.inventoryRoutes(mux)
	mux.HandleFunc("GET /api/stock/timezone", s.authorize("", s.stockTimezone))
	mux.HandleFunc("GET /api/product-image-catalog", s.authorize("admin", func(w http.ResponseWriter, _ *http.Request, _ user) {
		reply(w, 200, json.RawMessage(productCatalogJSON))
	}))
	mux.HandleFunc("GET /api/products/{id}/photo", s.authorize("", s.productPhoto))
	mux.HandleFunc("GET /api/products", s.authorize("", s.products))
	mux.HandleFunc("POST /api/products", s.authorize("admin", s.saveProduct))
	mux.HandleFunc("PUT /api/products/{id}", s.authorize("admin", s.saveProduct))
	mux.HandleFunc("GET /api/receipts", s.authorize("admin", s.receipts))
	mux.HandleFunc("POST /api/receipts", s.authorize("admin", s.saveReceipt))
	mux.HandleFunc("PUT /api/receipts/{id}", s.authorize("admin", s.saveReceipt))
	mux.HandleFunc("POST /api/receipts/{id}/post", s.authorize("admin", s.postReceipt))
	mux.HandleFunc("GET /api/batches", s.authorize("", s.batches))
	mux.HandleFunc("GET /api/movements", s.authorize("", s.movements))
	mux.HandleFunc("POST /api/writeoffs", s.authorize("", s.writeoff))
	mux.HandleFunc("GET /api/movements/{id}/photo", s.authorize("", s.photo))
}

// PostgreSQL returns the read models as JSON so one query sees a consistent snapshot.
func (s *server) stockList(w http.ResponseWriter, r *http.Request, query string) {
	var rows json.RawMessage
	if err := s.db.QueryRowContext(r.Context(), query).Scan(&rows); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, rows)
}

func (s *server) products(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(row ORDER BY name,id),'[]') FROM (
 SELECT p.id,p.name,p.category,c.name AS category_name,p.retail,trim_scale(p.markup)::text AS markup,
 coalesce((SELECT sum(remaining) FROM batches WHERE product_id=p.id),0) AS remaining,
 p.photo_key, pp.revision AS photo_revision
 FROM products p JOIN product_categories c ON c.id=p.category
 LEFT JOIN product_photos pp ON pp.product_id=p.id) row`)
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		fail(w, 404, "Запись не найдена")
		return 0, false
	}
	return id, true
}

func stockError(w http.ResponseWriter, err error) {
	var pg *pgconn.PgError
	switch {
	case errors.Is(err, sql.ErrNoRows):
		fail(w, 404, "Запись не найдена")
	case errors.As(err, &pg) && pg.Code == "23505":
		fail(w, 409, "Запись с таким значением уже существует")
	case errors.As(err, &pg) && pg.Code == "23503":
		fail(w, 400, "Проверьте выбранный товар или партию")
	default:
		internal(w, err)
	}
}

func (s *server) saveProduct(w http.ResponseWriter, r *http.Request, _ user) {
	var input struct {
		Name     string          `json:"name"`
		Category string          `json:"category"`
		Markup   json.RawMessage `json:"markup"`
		Photo    json.RawMessage `json:"photo"`
	}
	if !readLimit(w, r, &input, 6<<20) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len([]rune(input.Name)) > 120 || input.Category == "" {
		fail(w, 400, "Введите название до 120 символов и выберите категорию")
		return
	}
	var markup *string
	if input.Markup != nil {
		if err := json.Unmarshal(input.Markup, &markup); err != nil || markup != nil && !validMarkup(*markup) {
			fail(w, 400, "Введите наценку от −100 до 10000% с точностью до четырёх знаков")
			return
		}
	}
	var photo productPhotoInput
	var photoKey *string
	if input.Photo != nil {
		var err error
		photo, err = parseProductPhoto(input.Photo)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		if photo.Key != "" {
			photoKey = &photo.Key
		}
	}
	var id int64
	if r.Method == "PUT" {
		var ok bool
		id, ok = pathID(w, r)
		if !ok {
			return
		}
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()

	// Acquire the category lock before touching the product, just as deletion does.
	var category string
	err = tx.QueryRowContext(ctx, "SELECT id FROM product_categories WHERE id=$1 FOR KEY SHARE", input.Category).Scan(&category)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 400, "Выберите существующую категорию")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	if r.Method == "POST" {
		err = tx.QueryRowContext(ctx, "INSERT INTO products(name,category,markup,photo_key) VALUES($1,$2,$3,$4) RETURNING id", input.Name, category, markup, photoKey).Scan(&id)
	} else {
		err = tx.QueryRowContext(ctx, `UPDATE products SET name=$1,category=$2,
			markup=CASE WHEN $3 THEN $4::numeric ELSE markup END,
			photo_key=CASE WHEN $5 THEN $6 ELSE photo_key END WHERE id=$7 RETURNING id`,
			input.Name, category, input.Markup != nil, markup, input.Photo != nil, photoKey, id).Scan(&id)
	}
	if err != nil {
		stockError(w, err)
		return
	}
	if input.Photo != nil {
		if err = saveProductPhoto(ctx, tx, id, photo); err != nil {
			internal(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, map[string]int64{"id": id})
}

func (s *server) receipts(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(row ORDER BY id DESC),'[]') FROM (
 SELECT r.id,r.reference,r.received,r.version,r.posted_at,
 (SELECT coalesce(sum(quantity*cost),0) FROM receipt_lines WHERE receipt_id=r.id) AS total,
 (SELECT jsonb_agg(jsonb_build_object('product_id',l.product_id,'quantity',l.quantity,'cost',l.cost,
 'retail',l.retail,'previous_retail',l.previous_retail,'keep_price',l.keep_price,'markup',trim_scale(l.markup)::text)
 ORDER BY l.product_id) FROM receipt_lines l WHERE l.receipt_id=r.id) AS lines
 FROM receipts r) row`)
}

type receiptLine struct {
	ProductID      int64   `json:"product_id"`
	Quantity       int     `json:"quantity"`
	Cost           int64   `json:"cost"`
	Retail         int64   `json:"retail"`
	PreviousRetail int64   `json:"previous_retail"`
	KeepPrice      bool    `json:"keep_price"`
	Markup         *string `json:"markup"`
}

func (s *server) saveReceipt(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Reference string        `json:"reference"`
		Received  string        `json:"received"`
		Version   int           `json:"version"`
		Lines     []receiptLine `json:"lines"`
	}
	if !readLimit(w, r, &input, 32<<10) {
		return
	}
	input.Reference = strings.TrimSpace(input.Reference)
	date, err := time.Parse("2006-01-02", input.Received)
	if err != nil || date.Year() < 1 || input.Reference == "" || len([]rune(input.Reference)) > 120 || len(input.Lines) == 0 || len(input.Lines) > 40 {
		fail(w, 400, "Укажите номер, дату и от 1 до 40 строк")
		return
	}
	seen := map[int64]bool{}
	for _, line := range input.Lines {
		if line.ProductID <= 0 || seen[line.ProductID] || line.Quantity <= 0 || line.Quantity > 10000 ||
			line.Cost < 0 || line.Cost > maxPrice || line.Retail < 0 || line.Retail > maxPrice ||
			line.PreviousRetail < 0 || line.PreviousRetail > maxPrice ||
			(line.Markup != nil && (line.Cost == 0 || !validMarkup(*line.Markup))) {
			fail(w, 400, "Проверьте количество, цены и наценку. Товар можно указать один раз")
			return
		}
		seen[line.ProductID] = true
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	var id int64
	if r.Method == "POST" {
		err = tx.QueryRowContext(ctx, "INSERT INTO receipts(reference,received,created_by) VALUES($1,$2,$3) RETURNING id", input.Reference, input.Received, u.ID).Scan(&id)
	} else {
		var ok bool
		id, ok = pathID(w, r)
		if !ok {
			return
		}
		err = tx.QueryRowContext(ctx, `UPDATE receipts SET reference=$1,received=$2,version=version+1
  WHERE id=$3 AND posted_at IS NULL AND version=$4 RETURNING id`, input.Reference, input.Received, id, input.Version).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 409, "Черновик изменился или уже проведён. Откройте накладную заново")
			return
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, "DELETE FROM receipt_lines WHERE receipt_id=$1", id)
		}
	}
	if err != nil {
		stockError(w, err)
		return
	}
	for _, line := range input.Lines {
		_, err = tx.ExecContext(ctx, `INSERT INTO receipt_lines(receipt_id,product_id,quantity,cost,retail,previous_retail,keep_price,markup)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, id, line.ProductID, line.Quantity, line.Cost, line.Retail, line.PreviousRetail, line.KeepPrice, line.Markup)
		if err != nil {
			stockError(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, map[string]int64{"id": id})
}

func (s *server) postReceipt(w http.ResponseWriter, r *http.Request, u user) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input struct {
		Version int `json:"version"`
	}
	if !read(w, r, &input) {
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	var posted *time.Time
	var version int
	err = tx.QueryRowContext(ctx, "SELECT posted_at,version FROM receipts WHERE id=$1 FOR UPDATE", id).Scan(&posted, &version)
	if err != nil {
		stockError(w, err)
		return
	}
	if version != input.Version {
		fail(w, 409, "Черновик изменился. Откройте накладную заново")
		return
	}
	if posted != nil {
		reply(w, 200, map[string]int64{"id": id})
		return
	}
	// Lock prices in product order even when receipts overlap.
	if _, err = tx.ExecContext(ctx, `SELECT p.id FROM products p JOIN receipt_lines l ON l.product_id=p.id
 WHERE l.receipt_id=$1 ORDER BY p.id FOR NO KEY UPDATE OF p`, id); err != nil {
		internal(w, err)
		return
	}
	var stale bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM receipt_lines l JOIN products p ON p.id=l.product_id
 WHERE l.receipt_id=$1 AND p.retail<>l.previous_retail)`, id).Scan(&stale)
	if err != nil {
		internal(w, err)
		return
	}
	if stale {
		fail(w, 409, "Розничная цена изменилась. Откройте и сохраните черновик повторно")
		return
	}
	if err = applyReceipt(ctx, tx, id, u.ID); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, map[string]int64{"id": id})
}

func applyReceipt(ctx context.Context, tx *sql.Tx, id, author int64) error {
	if _, err := tx.ExecContext(ctx, `WITH incoming AS (
 INSERT INTO batches(receipt_id,product_id,remaining) SELECT receipt_id,product_id,quantity
 FROM receipt_lines WHERE receipt_id=$1 RETURNING id,remaining)
 INSERT INTO stock_movements(batch_id,quantity,reason,author_id) SELECT id,remaining,'receipt',$2 FROM incoming`, id, author); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE products p SET retail=CASE WHEN l.keep_price THEN p.retail ELSE l.retail END,
 markup=coalesce(l.markup,p.markup) FROM receipt_lines l WHERE l.product_id=p.id AND l.receipt_id=$1`, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE receipts SET posted_at=now(), posted_by=$2 WHERE id=$1", id, author); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *server) batches(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(row ORDER BY received,id),'[]') FROM (
 SELECT b.id,b.product_id,b.remaining,p.name,p.retail,r.received,r.reference,l.cost
 FROM batches b JOIN products p ON p.id=b.product_id JOIN receipts r ON r.id=b.receipt_id
 JOIN receipt_lines l ON l.receipt_id=b.receipt_id AND l.product_id=b.product_id) row`)
}

func (s *server) movements(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(row ORDER BY created_at DESC,id DESC),'[]') FROM (
 SELECT m.id,m.batch_id,m.quantity,m.reason,m.comment,m.created_at,p.name,l.cost,
 EXISTS(SELECT 1 FROM writeoff_photos WHERE movement_id=m.id) AS has_photo
 FROM stock_movements m JOIN batches b ON b.id=m.batch_id JOIN products p ON p.id=b.product_id
 JOIN receipt_lines l ON l.receipt_id=b.receipt_id AND l.product_id=b.product_id
 UNION ALL
 SELECT -m.id,NULL,m.quantity,m.reason,'Букет №' || b.id,m.created_at,b.name,b.cost,false
 FROM bouquet_movements m JOIN bouquets b ON b.id=m.bouquet_id) row`)
}

func (s *server) writeoff(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		BatchID   int64  `json:"batch_id"`
		Quantity  int    `json:"quantity"`
		Reason    string `json:"reason"`
		Comment   string `json:"comment"`
		Photo     []byte `json:"photo"`
		RequestID string `json:"request_id"`
	}
	if !readLimit(w, r, &input, 6<<20) {
		return
	}
	input.Comment = strings.TrimSpace(input.Comment)
	if input.BatchID <= 0 || input.Quantity <= 0 || input.Quantity > 10000 ||
		len([]rune(input.Comment)) > 1000 || !requestUUID.MatchString(input.RequestID) {
		fail(w, 400, "Проверьте партию, количество и длину комментария")
		return
	}
	switch input.Reason {
	case "wilt", "damage", "spoilage":
		if len(input.Photo) == 0 {
			fail(w, 400, "Для этой причины обязательно фото")
			return
		}
	case "shortage", "other":
		if input.Comment == "" {
			fail(w, 400, "Для этой причины обязателен комментарий")
			return
		}
	default:
		fail(w, 400, "Выберите причину списания")
		return
	}
	var media string
	if len(input.Photo) > 0 {
		config, format, err := image.DecodeConfig(bytes.NewReader(input.Photo))
		if len(input.Photo) > 4<<20 || err != nil || config.Width <= 0 || config.Height <= 0 ||
			int64(config.Width)*int64(config.Height) > 24_000_000 || (format != "jpeg" && format != "png") {
			fail(w, 400, "Выберите фото JPEG или PNG размером до 4 МБ и 24 Мп")
			return
		}
		media = "image/" + format
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	var remaining int
	if err = tx.QueryRowContext(ctx, "SELECT remaining FROM batches WHERE id=$1 FOR UPDATE", input.BatchID).Scan(&remaining); err != nil {
		stockError(w, err)
		return
	}
	var id int64
	var same bool
	err = tx.QueryRowContext(ctx, `SELECT m.id, m.batch_id=$2 AND m.quantity=$3 AND m.reason=$4 AND m.comment=$5 AND m.author_id=$6
 AND coalesce(p.content,''::bytea)=coalesce($7::bytea,''::bytea)
 FROM stock_movements m LEFT JOIN writeoff_photos p ON p.movement_id=m.id WHERE m.request_id=$1`,
		input.RequestID, input.BatchID, -input.Quantity, input.Reason, input.Comment, u.ID, input.Photo).Scan(&id, &same)
	if err == nil {
		if !same {
			fail(w, 409, "Этот запрос уже использован")
			return
		}
		reply(w, 200, map[string]int64{"id": id})
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		internal(w, err)
		return
	}
	if remaining < input.Quantity {
		fail(w, 409, "В партии недостаточно товара")
		return
	}
	err = tx.QueryRowContext(ctx, `INSERT INTO stock_movements(batch_id,quantity,reason,comment,author_id,request_id)
 VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, input.BatchID, -input.Quantity, input.Reason, input.Comment, u.ID, input.RequestID).Scan(&id)
	if err != nil {
		stockError(w, err)
		return
	}
	if len(input.Photo) > 0 {
		if _, err = tx.ExecContext(ctx, "INSERT INTO writeoff_photos VALUES($1,$2,$3)", id, media, input.Photo); err != nil {
			internal(w, err)
			return
		}
	}
	if _, err = tx.ExecContext(ctx, "UPDATE batches SET remaining=remaining-$1 WHERE id=$2", input.Quantity, input.BatchID); err != nil {
		internal(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, map[string]int64{"id": id})
}

func (s *server) photo(w http.ResponseWriter, r *http.Request, _ user) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var media string
	var data []byte
	if err := s.db.QueryRowContext(r.Context(), "SELECT media_type,content FROM writeoff_photos WHERE movement_id=$1", id).Scan(&media, &data); err != nil {
		stockError(w, err)
		return
	}
	w.Header().Set("Content-Type", media)
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = w.Write(data)
}
