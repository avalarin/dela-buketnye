package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"

	"dela-buketnye/migrations"
	"github.com/pressly/goose/v3"
)

func TestAccessLifecycle(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to an empty disposable PostgreSQL database")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	goose.SetBaseFS(migrations.Files)
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpTo(db, ".", 1); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpTo(db, ".", 3); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO products(name,category) VALUES ('Existing product','flower')"); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpTo(db, ".", 5); err != nil {
		t.Fatal(err)
	}
	if err := resetSuperadmin(context.Background(), db, "previous@example.test", strings.NewReader("previous-test-password")); err != nil {
		t.Fatal(err)
	}
	var oldSale int64
	if err := db.QueryRow(`INSERT INTO sales(payment,total,cost,lines,author_id,created_at)
 SELECT 'cash',12500,6000,'[]',id,'2023-03-10T10:00:00Z' FROM users RETURNING id`).Scan(&oldSale); err != nil {
		t.Fatal(err)
	}
	if err := goose.Up(db, "."); err != nil {
		t.Fatal(err)
	}
	var legacySale bool
	if err := db.QueryRow(`SELECT total=12500 AND cost=6000 AND client_id IS NULL AND bonus_spent=0
 AND bonus_remaining=0 AND bonus_earned=0 FROM sales WHERE id=$1`, oldSale).Scan(&legacySale); err != nil || !legacySale {
		t.Fatalf("migration altered legacy sale: %v", err)
	}
	if err := goose.Up(db, "."); err != nil {
		t.Fatal(err)
	}
	var categoryID, categoryName string
	err = db.QueryRow(`SELECT p.category,c.name FROM products p
		JOIN product_categories c ON c.id=p.category WHERE p.name='Existing product'`).Scan(&categoryID, &categoryName)
	if err != nil || categoryID != "flower" || categoryName != "Цветы" {
		t.Fatalf("migration changed the existing product category: %q %q, %v", categoryID, categoryName, err)
	}
	s := &server{db: db, origin: "https://test.example"}
	handler := s.routes()
	request := func(method, path string, input any, session *http.Cookie, origin string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(input)
		r := httptest.NewRequest(method, path, bytes.NewReader(body))
		r.Header.Set("Origin", origin)
		if session != nil {
			r.AddCookie(session)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	call := func(method, path string, input any, session *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(method, path, input, session, s.origin)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, status, w.Body)
		}
		return w
	}

	owner := credentials{Email: "owner@example.test", Password: "owner-test-password"}
	call("GET", "/api/setup", nil, nil, 404)
	call("POST", "/api/setup", owner, nil, 405)
	call("POST", "/api/login", owner, nil, 401)
	if err := resetSuperadmin(context.Background(), db, owner.Email, strings.NewReader("short")); err == nil {
		t.Fatal("short password accepted")
	}
	if err := resetSuperadmin(context.Background(), db, owner.Email, strings.NewReader(owner.Password)); err != nil {
		t.Fatal(err)
	}
	oldSession := call("POST", "/api/login", owner, nil, 200).Result().Cookies()[0]
	var initial user
	readOwner := call("GET", "/api/me", nil, oldSession, 200)
	if err := json.Unmarshal(readOwner.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	replacementOwner := credentials{Email: "new-owner@example.test", Password: "new-owner-password"}
	if err := resetSuperadmin(context.Background(), db, replacementOwner.Email, strings.NewReader(replacementOwner.Password)); err != nil {
		t.Fatal(err)
	}
	call("GET", "/api/me", nil, oldSession, 401)
	call("POST", "/api/login", owner, nil, 401)
	rootLogin := call("POST", "/api/login", replacementOwner, nil, 200)
	var current user
	if err := json.Unmarshal(rootLogin.Body.Bytes(), &current); err != nil || current.ID != initial.ID || current.Role != "superadmin" {
		t.Fatalf("expected same superadmin ID: initial=%+v current=%+v err=%v", initial, current, err)
	}
	root := rootLogin.Result().Cookies()[0]
	if !root.Secure || !root.HttpOnly || root.SameSite != http.SameSiteStrictMode {
		t.Fatalf("insecure cookie: %+v", root)
	}
	if w := request("POST", "/api/logout", nil, root, "https://other.example"); w.Code != 403 {
		t.Fatalf("foreign origin returned %d", w.Code)
	}

	employee := credentials{Email: "seller@example.test", Password: "employee-test-password", Role: "seller"}
	call("POST", "/api/users", employee, root, 201)
	call("POST", "/api/users", employee, root, 409)
	if err := resetSuperadmin(context.Background(), db, employee.Email, strings.NewReader("test-owner-password")); err == nil {
		t.Fatal("reset accepted an email assigned to a staff account")
	}
	call("GET", "/api/me", nil, root, 200)
	employee.Role = ""
	staff := call("POST", "/api/login", employee, nil, 200).Result().Cookies()[0]
	call("GET", "/api/users", nil, staff, 403)
	call("GET", "/api/shop", nil, staff, 403)
	call("GET", "/api/product-image-catalog", nil, nil, 401)
	call("GET", "/api/product-image-catalog", nil, staff, 403)
	var entries []catalogPhoto
	catalog := call("GET", "/api/product-image-catalog", nil, root, 200)
	if err := json.Unmarshal(catalog.Body.Bytes(), &entries); err != nil || len(entries) != len(productCatalog) {
		t.Fatalf("invalid catalog response: %v", err)
	}
	product := map[string]any{"name": "Catalog photo test", "category": "flower", "photo": map[string]string{"key": "rose-1"}}
	call("POST", "/api/products", product, staff, 403)
	var photoProduct struct{ ID int64 }
	if err := json.Unmarshal(call("POST", "/api/products", product, root, 200).Body.Bytes(), &photoProduct); err != nil || photoProduct.ID == 0 {
		t.Fatalf("product id: %v", err)
	}
	productPath := "/api/products/" + strconv.FormatInt(photoProduct.ID, 10)
	product["photo"] = map[string]string{"data": "aGVsbG8="}
	call("PUT", productPath, product, root, 400)
	product["photo"] = map[string]string{"key": "unknown"}
	call("PUT", productPath, product, root, 400)
	delete(product, "photo")
	call("PUT", productPath, product, root, 200)
	var photoKey string
	if err := db.QueryRow("SELECT photo_key FROM products WHERE id=$1", photoProduct.ID).Scan(&photoKey); err != nil || photoKey != "rose-1" {
		t.Fatalf("photo key after rejected and omitted updates: %q, %v", photoKey, err)
	}
	product["photo"] = map[string]string{"data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOY0JAAAAMUAXEuPPlKAAAAAElFTkSuQmCC"}
	call("PUT", productPath, product, root, 200)
	call("GET", productPath+"/photo", nil, nil, 401)
	uploaded := call("GET", productPath+"/photo", nil, staff, 200)
	if uploaded.Header().Get("Content-Type") != "image/png" || uploaded.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("unexpected image headers: %v", uploaded.Header())
	}
	product["photo"] = nil
	call("PUT", productPath, product, root, 200)
	call("GET", productPath+"/photo", nil, staff, 404)
	t.Run("commerce", func(t *testing.T) {
		testCommerce(t, db, func(method, path string, input any, session *http.Cookie) *httptest.ResponseRecorder {
			return request(method, path, input, session, s.origin)
		}, root, staff)
	})
	t.Run("loyalty", func(t *testing.T) {
		testLoyalty(t, db, func(method, path string, input any, session *http.Cookie) *httptest.ResponseRecorder {
			return request(method, path, input, session, s.origin)
		}, root, staff)
	})
	t.Run("inventory", func(t *testing.T) {
		testInventory(t, db, func(method, path string, input any, session *http.Cookie) *httptest.ResponseRecorder {
			return request(method, path, input, session, s.origin)
		}, root, staff)
	})
	call("GET", "/api/stock/timezone", nil, staff, 200)
	call("PUT", "/api/shop", map[string]string{"timezone": "Asia/Aqtau"}, staff, 403)
	var id int
	if err := db.QueryRow("SELECT id FROM users WHERE email=$1", employee.Email).Scan(&id); err != nil {
		t.Fatal(err)
	}
	path := "/api/users/" + strconv.Itoa(id)
	unauthorizedCreate := credentials{Email: "forbidden@example.test", Password: "test-password", Role: "seller"}
	disable := map[string]bool{"active": false}
	call("POST", "/api/users", unauthorizedCreate, staff, 403)
	call("PATCH", path, disable, staff, 403)
	call("PATCH", path, map[string]string{"role": "admin"}, root, 200)
	call("GET", "/api/users", nil, staff, 403)
	call("POST", "/api/users", unauthorizedCreate, staff, 403)
	call("PATCH", path, disable, staff, 403)
	call("GET", "/api/me", nil, staff, 200)
	// Creating the same email as superadmin also proves the denied requests inserted nothing.
	call("POST", "/api/users", unauthorizedCreate, root, 201)
	ownerPath := "/api/users/" + strconv.FormatInt(current.ID, 10)
	call("PATCH", ownerPath, map[string]any{"role": "seller", "active": false, "password": "test-password"}, root, 404)
	call("GET", "/api/me", nil, root, 200)
	call("PUT", "/api/shop", map[string]string{"timezone": "Local"}, staff, 400)
	call("PUT", "/api/shop", map[string]string{"timezone": "Asia/Aqtau"}, staff, 200)
	read := call("GET", "/api/shop", nil, root, 200)
	var settings shopSettings
	if err := json.Unmarshal(read.Body.Bytes(), &settings); err != nil || settings != (shopSettings{Timezone: "Asia/Aqtau", Currency: "KZT", Markup: "0"}) {
		t.Fatalf("stored settings=%+v, err=%v", settings, err)
	}
	call("PATCH", path, map[string]string{"password": "replacement-password"}, root, 200)
	call("GET", "/api/me", nil, staff, 401)
	call("POST", "/api/login", employee, nil, 401)
	employee.Password = "replacement-password"
	staff = call("POST", "/api/login", employee, nil, 200).Result().Cookies()[0]
	call("POST", "/api/logout", nil, staff, 204)
	call("GET", "/api/me", nil, staff, 401)
	staff = call("POST", "/api/login", employee, nil, 200).Result().Cookies()[0]
	call("PATCH", path, map[string]bool{"active": false}, root, 200)
	call("GET", "/api/me", nil, staff, 401)
	call("POST", "/api/login", employee, nil, 401)

	for _, boundary := range []struct {
		length int
		valid  bool
	}{{5, false}, {6, true}, {72, true}, {73, false}} {
		length := strconv.Itoa(boundary.length)
		account := credentials{
			Email: "password-" + length + "@example.test", Role: "seller",
			Password: strings.Repeat("🌷", boundary.length),
		}
		if !boundary.valid {
			call("POST", "/api/users", account, root, 400)
			continue
		}
		call("POST", "/api/users", account, root, 201)
		account.Role = ""
		call("POST", "/api/login", account, nil, 200)
	}
	editAccount := credentials{Email: unauthorizedCreate.Email, Password: unauthorizedCreate.Password}
	editRow := call("POST", "/api/login", editAccount, nil, 200)
	var editable user
	if err := json.Unmarshal(editRow.Body.Bytes(), &editable); err != nil {
		t.Fatal(err)
	}
	editPath := "/api/users/" + strconv.FormatInt(editable.ID, 10)
	for _, length := range []int{5, 6, 72, 73} {
		password := strings.Repeat("🌹", length)
		if length == 5 || length == 73 {
			call("PATCH", editPath, map[string]string{"password": password}, root, 400)
			call("POST", "/api/login", editAccount, nil, 200)
			continue
		}
		call("PATCH", editPath, map[string]string{"password": password}, root, 200)
		editAccount.Password = password
		call("POST", "/api/login", editAccount, nil, 200)
	}
}
