package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

const maxCommerceTotal = 1_000_000_000_000_000

type commerceError struct {
	status  int
	message string
}

func (e commerceError) Error() string { return e.message }

func invalid(message string) error  { return commerceError{400, message} }
func conflict(message string) error { return commerceError{409, message} }

func commerceFailure(w http.ResponseWriter, err error) {
	var issue commerceError
	if errors.As(err, &issue) {
		fail(w, issue.status, issue.message)
		return
	}
	stockError(w, err)
}

type component struct {
	ProductID int64         `json:"product_id"`
	Quantity  int64         `json:"quantity"`
	Batches   []batchChoice `json:"batches,omitempty"`
}

type batchChoice struct {
	BatchID  int64 `json:"batch_id"`
	Quantity int64 `json:"quantity"`
}

type allocation struct {
	batchChoice
	ProductID int64  `json:"product_id"`
	Name      string `json:"name"`
	Cost      int64  `json:"cost"`
	Retail    int64  `json:"retail"`
}

type assemblyComponent struct {
	component
	UnitPrice *int64 `json:"unit_price,omitempty"`
}

type assemblyInput struct {
	RecipeID       int64               `json:"recipe_id"`
	Name           string              `json:"name"`
	Fee            int64               `json:"fee"`
	Price          *int64              `json:"price"`
	Recommendation *int64              `json:"recommendation,omitempty"`
	Components     []assemblyComponent `json:"components"`
}

type saleChoice struct {
	component
	BouquetID int64          `json:"bouquet_id"`
	Assembly  *assemblyInput `json:"assembly"`
	UnitPrice *int64         `json:"unit_price,omitempty"`
}

type saleLine struct {
	ProductID   int64        `json:"product_id,omitempty"`
	BouquetID   int64        `json:"bouquet_id,omitempty"`
	Name        string       `json:"name"`
	Quantity    int64        `json:"quantity"`
	Returned    int64        `json:"returned"`
	Price       int64        `json:"price"`
	Cost        int64        `json:"cost"`
	Allocations []allocation `json:"allocations,omitempty"`
}

type disposition struct {
	Outcome string        `json:"outcome"`
	Salvage []batchChoice `json:"salvage"`
}

type returnChoice struct {
	disposition
	Line     int   `json:"line"`
	Quantity int64 `json:"quantity"`
}

type commerceInput struct {
	RequestID  string `json:"request_id"`
	ClientID   int64  `json:"client_id,omitempty"`
	BonusSpend int64  `json:"bonus_spend,omitempty"`
	assemblyInput
	disposition
	Payment string         `json:"payment"`
	Lines   []saleChoice   `json:"lines"`
	Returns []returnChoice `json:"returns"`
	Full    bool           `json:"full"`
	Version int            `json:"version"`
	Total   *int64         `json:"total"`
	Comment string         `json:"comment"`
}

type commerceTx struct {
	ctx    context.Context
	tx     *sql.Tx
	author user
	key    string
}

func (s *server) commerceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/recipes", s.authorize("", s.recipes))
	mux.HandleFunc("GET /api/bouquets", s.authorize("", s.bouquets))
	mux.HandleFunc("GET /api/sales", s.authorize("", s.sales))
	mux.HandleFunc("POST /api/recipes", s.authorize("admin", s.commerce("recipe")))
	mux.HandleFunc("PUT /api/recipes/{id}", s.authorize("admin", s.commerce("recipe")))
	mux.HandleFunc("POST /api/bouquets", s.authorize("", s.commerce("assembly")))
	mux.HandleFunc("POST /api/bouquets/{id}/dismantle", s.authorize("", s.commerce("dismantle")))
	mux.HandleFunc("POST /api/sales", s.authorize("", s.commerce("sale")))
	mux.HandleFunc("POST /api/sales/{id}/payment", s.authorize("", s.commerce("payment")))
	mux.HandleFunc("POST /api/sales/{id}/return", s.authorize("", s.commerce("return")))
	mux.HandleFunc("POST /api/sales/{id}/adjustment", s.authorize("admin", s.commerce("adjustment")))
}

func (s *server) recipes(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(r ORDER BY name,id),'[]') FROM recipes r`)
}

func (s *server) bouquets(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(b ORDER BY id DESC),'[]') FROM bouquets b WHERE status='display'`)
}

func (s *server) sales(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(row ORDER BY id DESC),'[]') FROM (
 SELECT s.*, u.email AS author, coalesce((SELECT jsonb_agg(to_jsonb(e)||jsonb_build_object('author',a.email) ORDER BY e.id)
 FROM sale_events e JOIN users a ON a.id=e.author_id WHERE e.sale_id=s.id),'[]') AS events
 FROM sales s JOIN users u ON u.id=s.author_id) row`)
}

func (s *server) commerce(action string) func(http.ResponseWriter, *http.Request, user) {
	return func(w http.ResponseWriter, r *http.Request, u user) {
		var input commerceInput
		if !readLimit(w, r, &input, 128<<10) {
			return
		}
		if !requestUUID.MatchString(input.RequestID) {
			fail(w, 400, "Некорректный номер операции")
			return
		}
		var id int64
		if r.PathValue("id") != "" {
			var ok bool
			id, ok = pathID(w, r)
			if !ok {
				return
			}
		}
		if action == "return" && u.Role == "seller" && !input.Full {
			fail(w, 403, "Частичный возврат доступен администратору")
			return
		}

		ctx := r.Context()
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			internal(w, err)
			return
		}
		defer tx.Rollback()
		c := commerceTx{ctx, tx, u, input.RequestID}
		result, err := c.execute(action, id, input)
		if err == nil {
			err = tx.Commit()
		}
		if err != nil {
			commerceFailure(w, err)
			return
		}
		reply(w, 200, map[string]int64{"id": result})
	}
}

func (c commerceTx) execute(action string, id int64, input commerceInput) (int64, error) {
	// Serialize commerce transactions within this environment, including idempotency checks.
	// Batch updates also acquire row locks shared with warehouse writeoffs.
	if err := c.lockCommerce(); err != nil {
		return 0, err
	}
	payload, err := json.Marshal(struct {
		ID    int64
		Input commerceInput
	}{id, input})
	if err != nil {
		return 0, err
	}
	var same bool
	var result int64
	err = c.tx.QueryRowContext(c.ctx, `SELECT author_id=$2 AND action=$3 AND payload=$4::jsonb,result_id
 FROM commerce_requests WHERE id=$1`, c.key, c.author.ID, action, payload).Scan(&same, &result)
	if err == nil {
		if !same {
			return 0, conflict("Этот номер операции уже использован")
		}
		return result, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if _, err = c.tx.ExecContext(c.ctx, `INSERT INTO commerce_requests(id,author_id,action,payload) VALUES($1,$2,$3,$4)`,
		c.key, c.author.ID, action, payload); err != nil {
		return 0, err
	}

	if action != "sale" && (input.ClientID != 0 || input.BonusSpend != 0) {
		return 0, invalid("Клиента и бонусы можно указать при проведении продажи")
	}
	// Use the same product lock order as receipt posting.
	var productIDs []int64
	if action == "assembly" {
		for _, item := range input.Components {
			productIDs = append(productIDs, item.ProductID)
		}
	}
	if action == "sale" || action == "adjustment" {
		for _, line := range input.Lines {
			if line.Assembly == nil {
				productIDs = append(productIDs, line.ProductID)
				continue
			}
			for _, item := range line.Assembly.Components {
				productIDs = append(productIDs, item.ProductID)
			}
		}
	}
	if len(productIDs) > 0 {
		if _, err := c.tx.ExecContext(c.ctx, `SELECT id FROM products WHERE id=ANY($1::bigint[]) ORDER BY id FOR SHARE`, productIDs); err != nil {
			return 0, err
		}
	}

	switch action {
	case "recipe":
		result, err = c.saveRecipe(id, input.assemblyInput)
	case "assembly":
		var line saleLine
		line, err = c.assemble(input.assemblyInput, false)
		result = line.BouquetID
	case "dismantle":
		result = id
		err = c.resolveBouquet(id, "display", input.disposition)
	case "sale":
		result, err = c.sell(input)
	default:
		result = id
		err = c.changeSale(id, action, input)
	}
	if err != nil {
		return 0, err
	}
	_, err = c.tx.ExecContext(c.ctx, `UPDATE commerce_requests SET result_id=$2 WHERE id=$1`, c.key, result)
	return result, err
}

func validQuantity(quantity int64) bool   { return quantity > 0 && quantity <= 10_000 }
func validCommercePrice(price int64) bool { return price >= 0 && price <= maxPrice }
func validPayment(payment string) bool {
	return payment == "kaspi" || payment == "card" || payment == "cash"
}

func validateAssembly(input assemblyInput) (string, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" || utf8.RuneCountInString(name) > 120 || !validCommercePrice(input.Fee) ||
		len(input.Components) == 0 || len(input.Components) > 40 {
		return "", invalid("Укажите название, доплату и от 1 до 40 компонентов")
	}
	seen := make(map[int64]bool)
	for _, item := range input.Components {
		if item.ProductID <= 0 || !validQuantity(item.Quantity) || seen[item.ProductID] {
			return "", invalid("Компоненты должны содержать разные товары и количество от 1 до 10 000")
		}
		seen[item.ProductID] = true
	}
	return name, nil
}

func (c commerceTx) saveRecipe(id int64, input assemblyInput) (int64, error) {
	name, err := validateAssembly(input)
	if err != nil {
		return 0, err
	}
	for _, item := range input.Components {
		if item.UnitPrice != nil {
			return 0, invalid("Цена компонента задаётся при сборке букета")
		}
		if len(item.Batches) != 0 {
			return 0, invalid("Партии выбираются при сборке букета")
		}
		var exists bool
		if err := c.tx.QueryRowContext(c.ctx, `SELECT EXISTS(SELECT 1 FROM products WHERE id=$1)`, item.ProductID).Scan(&exists); err != nil {
			return 0, err
		}
		if !exists {
			return 0, invalid("Выберите товар из каталога")
		}
	}
	data, err := json.Marshal(input.Components)
	if err != nil {
		return 0, err
	}
	if id == 0 {
		err = c.tx.QueryRowContext(c.ctx, `INSERT INTO recipes(name,fee,components) VALUES($1,$2,$3) RETURNING id`, name, input.Fee, data).Scan(&id)
	} else {
		err = c.tx.QueryRowContext(c.ctx, `UPDATE recipes SET name=$2,fee=$3,components=$4 WHERE id=$1 RETURNING id`, id, name, input.Fee, data).Scan(&id)
	}
	return id, err
}
