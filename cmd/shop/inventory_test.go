package main

import (
	"bytes"
	"compress/gzip"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testInventory(t *testing.T, db *sql.DB, request func(string, string, any, *http.Cookie) *httptest.ResponseRecorder, admin, seller *http.Cookie) {
	t.Helper()
	type obj = map[string]any
	call := func(method, path string, body any, who *http.Cookie, code int) *httptest.ResponseRecorder {
		t.Helper()
		resp := request(method, path, body, who)
		if resp.Code != code {
			t.Fatalf("%s %s: %d != %d: %s", method, path, resp.Code, code, resp.Body)
		}
		return resp
	}
	id := func(path string, data any) int64 {
		t.Helper()
		w := call("POST", path, data, admin, 200)
		var r struct{ ID int64 }
		if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil || r.ID < 1 {
			t.Fatalf("id: %v %v", r, err)
		}
		return r.ID
	}
	scalar := func(q string, args ...any) int64 {
		t.Helper()
		var n int64
		if e := db.QueryRow(q, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	want := func(got, want int64) {
		t.Helper()
		if got != want {
			t.Fatalf("got %d want %d", got, want)
		}
	}
	seq := 0
	key := func() string { seq++; return fmt.Sprintf("11000000-0000-0000-0000-%012d", seq) }
	const path = "/api/inventory"
	call("GET", path, nil, nil, 401)
	call("GET", path, nil, seller, 403)
	call("POST", path, obj{}, nil, 401)
	call("POST", path, obj{}, seller, 403)
	flower := id("/api/products", obj{"name": "Пересчёт · роза", "category": "flower"})
	paper := id("/api/products", obj{"name": "Пересчёт · бумага", "category": "packaging"})
	receipt := id("/api/receipts", obj{"reference": "Тест пересчёта", "received": "2026-12-01", "lines": []obj{{"product_id": flower, "quantity": 10, "cost": 40000, "retail": 70000}}})
	id(fmt.Sprintf("/api/receipts/%d/post", receipt), obj{"version": 1})
	sale := func(q int64) int64 {
		return id("/api/sales", obj{"request_id": key(), "payment": "cash", "lines": []obj{{"product_id": flower, "quantity": q}}})
	}
	prevSale := sale(4)
	batch := scalar("SELECT id FROM batches WHERE receipt_id=$1", receipt)
	var sheet struct {
		Today    string
		Products []struct {
			ID, Version int64
			Lots        []struct{ ID, Remaining, Cost int64 }
		}
	}
	if err := json.Unmarshal(call("GET", path, nil, admin, 200).Body.Bytes(), &sheet); err != nil || sheet.Today == "" {
		t.Fatalf("invalid sheet %v", err)
	}
	var version int64
	for _, p := range sheet.Products {
		if p.ID == flower {
			version = p.Version
			want(p.Lots[0].Remaining, 6)
			want(p.Lots[0].Cost, 40000)
		}
	}
	want(version, 2)
	item := func(product, version int64, lines ...obj) obj {
		return obj{"product_id": product, "version": version, "lines": lines}
	}
	line := func(b, q, c int64) obj { return obj{"batch_id": b, "quantity": q, "cost": c} }
	added := func(q, c int64) obj { return obj{"quantity": q, "cost": c, "received": "2026-12-05"} }
	doc := func(items ...obj) obj {
		return obj{"reason": "Пересчёт после смены", "request_id": key(), "items": items}
	}
	run := doc(item(flower, version, line(batch, 5, 45000)), item(paper, 0, added(3, 12000), added(4, 15000)))
	run["reason"] = " "
	call("POST", path, run, admin, 400)
	run["reason"] = "Пересчёт после смены"
	bad := doc(item(flower, version, line(batch, 3, 20000)), item(paper, 1, added(2, 500)))
	call("POST", path, bad, admin, 409)
	want(scalar("SELECT remaining FROM batches WHERE id=$1", batch), 6)
	want(scalar("SELECT count(*) FROM inventory_checks"), 0)
	call("POST", path, doc(item(paper, 0, added(2, -1))), admin, 400)
	call("POST", path, doc(item(flower, version, line(batch, 3, 40000), line(batch, 4, 40000))), admin, 400)
	posted := id(path, run)
	want(id(path, run), posted)
	run["reason"] = "Новое обоснование"
	call("POST", path, run, admin, 409)
	want(scalar("SELECT count(*) FROM stock_movements WHERE inventory_id=$1", posted), 5)
	want(scalar("SELECT count(*) FROM stock_movements WHERE inventory_id=$1 AND comment='Пересчёт после смены'", posted), 5)
	want(scalar("SELECT sum(remaining) FROM batches WHERE product_id=$1", paper), 7)
	want(scalar("SELECT sum(remaining) FROM batches WHERE product_id=$1", flower), 5)
	want(scalar("SELECT remaining FROM batches WHERE id=$1", batch), 0)
	want(scalar("SELECT cost FROM sales WHERE id=$1", prevSale), 160000)
	want(scalar("SELECT cost FROM receipt_lines WHERE receipt_id=$1", receipt), 40000)
	want(scalar("SELECT retail FROM products WHERE id=$1", flower), 70000)
	want(scalar("SELECT cost FROM sales WHERE id=$1", sale(1)), 45000)
	// A return of the original sale goes back to its original lot and cost.
	id(fmt.Sprintf("/api/sales/%d/return", prevSale), obj{"request_id": key(), "returns": []obj{{"line": 1, "quantity": 4}}, "full": true, "version": 1})
	want(scalar("SELECT remaining FROM batches WHERE id=$1", batch), 4)
	getVersion := func(p int64) int64 {
		return scalar("SELECT count(*) FROM stock_movements m JOIN batches b ON b.id=m.batch_id WHERE b.product_id=$1", p)
	}
	v := getVersion(paper)
	a, b := doc(item(paper, v, added(1, 100))), doc(item(paper, v, added(2, 100)))
	ch := make(chan int, 2)
	for _, body := range []obj{a, b} {
		go func() { ch <- request("POST", path, body, admin).Code }()
	}
	x, y := <-ch, <-ch
	if !(x == 200 && y == 409 || x == 409 && y == 200) {
		t.Fatalf("concurrent: %d %d", x, y)
	}
	want(scalar(`SELECT count(*) FROM batches b WHERE b.remaining<>(SELECT sum(m.quantity) FROM stock_movements m WHERE m.batch_id=b.id)`), 0)
}

func TestInventoryCompressedSheet(t *testing.T) {
	raw := `{"reason":"Пересчёт","items":[]}` + strings.Repeat(" ", 65536)
	for _, tc := range []struct {
		source string
		valid  bool
	}{{raw, true}, {raw + strings.Repeat(" ", 1<<20), false}} {
		var b bytes.Buffer
		z := gzip.NewWriter(&b)
		if _, err := z.Write([]byte(tc.source)); err != nil {
			t.Fatal(err)
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		if b.Len() > 32768 {
			t.Fatal("compressed payload exceeds proxy limit")
		}
		r := httptest.NewRequest("POST", "/api/inventory", &b)
		r.Header.Set("Content-Encoding", "gzip")
		w := httptest.NewRecorder()
		var input invInput
		if readInventory(w, r, &input) != tc.valid || tc.valid && input.Reason != "Пересчёт" {
			t.Fatalf("compressed input: %+v %v", input, w.Code)
		}
	}
}
