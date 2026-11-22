package main

import (
	"net/http"
	"strings"
)

func (s *server) categoryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/categories", s.authorize("", s.categories))
	mux.HandleFunc("POST /api/categories", s.authorize("admin", s.saveCategory))
	mux.HandleFunc("PUT /api/categories/{id}", s.authorize("admin", s.saveCategory))
	mux.HandleFunc("DELETE /api/categories/{id}", s.authorize("admin", s.deleteCategory))
}

func (s *server) categories(w http.ResponseWriter, r *http.Request, _ user) {
	s.stockList(w, r, `SELECT coalesce(jsonb_agg(row ORDER BY name,id),'[]') FROM (
	SELECT c.id,c.name,count(p.id) AS product_count
	FROM product_categories c LEFT JOIN products p ON p.category=c.id GROUP BY c.id) row`)
}

func (s *server) saveCategory(w http.ResponseWriter, r *http.Request, _ user) {
	var input struct {
		Name string `json:"name"`
	}
	if !read(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len([]rune(input.Name)) > 120 {
		fail(w, 400, "Введите название категории до 120 символов")
		return
	}
	var id string
	var err error
	ctx := r.Context()
	if r.Method == "POST" {
		err = s.db.QueryRowContext(ctx, "INSERT INTO product_categories(name) VALUES($1) RETURNING id", input.Name).Scan(&id)
	} else {
		err = s.db.QueryRowContext(ctx, "UPDATE product_categories SET name=$1 WHERE id=$2 RETURNING id", input.Name, r.PathValue("id")).Scan(&id)
	}
	if err != nil {
		stockError(w, err)
		return
	}
	reply(w, 200, map[string]string{"id": id})
}

func (s *server) deleteCategory(w http.ResponseWriter, r *http.Request, _ user) {
	source := r.PathValue("id")
	target := r.URL.Query().Get("target")
	if target == "" || target == source {
		fail(w, 400, "Выберите другую категорию для переноса товаров")
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()

	// Lock both categories in the same order for concurrent deletions.
	var sourceExists, targetExists bool
	err = tx.QueryRowContext(ctx, `WITH locked AS (
		SELECT id FROM product_categories WHERE id IN ($1,$2) ORDER BY id FOR UPDATE
	)
	SELECT coalesce(bool_or(id=$1),false),coalesce(bool_or(id=$2),false) FROM locked`, source, target).Scan(&sourceExists, &targetExists)
	if err != nil {
		internal(w, err)
		return
	}
	if !sourceExists {
		fail(w, 404, "Категория не найдена")
		return
	}
	if !targetExists {
		fail(w, 409, "Категория для переноса была удалена. Выберите другую")
		return
	}
	if _, err = tx.ExecContext(ctx, "UPDATE products SET category=$1 WHERE category=$2", target, source); err != nil {
		internal(w, err)
		return
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM product_categories WHERE id=$1", source); err != nil {
		internal(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}
	reply(w, 204, nil)
}
