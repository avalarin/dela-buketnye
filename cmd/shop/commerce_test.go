package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func testCommerce(t *testing.T, db *sql.DB, request func(string, string, any, *http.Cookie) *httptest.ResponseRecorder, admin, seller *http.Cookie) {
	type jsonObject = map[string]any
	readID := func(response *httptest.ResponseRecorder) int64 {
		t.Helper()
		var result struct{ ID int64 }
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || result.ID == 0 {
			t.Fatalf("operation id missing: %s (%v)", response.Body, err)
		}
		return result.ID
	}
	call := func(method, path string, input any, session *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		response := request(method, path, input, session)
		if response.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, response.Code, status, response.Body)
		}
		return response
	}
	var sequence int
	key := func() string {
		sequence++
		return fmt.Sprintf("c0000000-0000-0000-0000-%012d", sequence)
	}
	post := func(path string, input jsonObject, session *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		if input["request_id"] == nil {
			input["request_id"] = key()
		}
		return call("POST", path, input, session, status)
	}
	scalar := func(query string, args ...any) int64 {
		t.Helper()
		var value int64
		if err := db.QueryRow(query, args...).Scan(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	want := func(got, expected int64) {
		t.Helper()
		if got != expected {
			t.Fatalf("got %d, want %d", got, expected)
		}
	}

	call("GET", "/api/sales", nil, nil, 401)
	rose := readID(call("POST", "/api/products", jsonObject{"name": "Роза этапа 3", "category": "flower"}, admin, 200))
	wrap := readID(call("POST", "/api/products", jsonObject{"name": "Упаковка этапа 3", "category": "packaging"}, admin, 200))
	receive := func(product, quantity, cost, retail, previous int64, date string) int64 {
		t.Helper()
		id := readID(call("POST", "/api/receipts", jsonObject{"reference": "Поставка этапа 3", "received": date,
			"lines": []jsonObject{{"product_id": product, "quantity": quantity, "cost": cost, "retail": retail, "previous_retail": previous, "keep_price": false, "markup": nil}}}, admin, 200))
		call("POST", fmt.Sprintf("/api/receipts/%d/post", id), jsonObject{"version": 1}, admin, 200)
		return scalar("SELECT id FROM batches WHERE receipt_id=$1", id)
	}
	oldRose := receive(rose, 3, 40000, 75000, 0, "2026-10-01")
	newRose := receive(rose, 11, 48000, 75000, 75000, "2026-10-02")
	pack := receive(wrap, 5, 10000, 50000, 0, "2026-10-02")
	balance := func(batch int64) int64 { return scalar("SELECT remaining FROM batches WHERE id=$1", batch) }
	components := []component{{ProductID: rose, Quantity: 5}, {ProductID: wrap, Quantity: 1}}
	recipe := jsonObject{"name": "Пять роз", "fee": 0, "components": components}
	post("/api/recipes", recipe, seller, 403)
	recipeID := readID(post("/api/recipes", recipe, admin, 200))
	price := int64(450000)
	assembly := assemblyInput{RecipeID: recipeID, Name: "Пять роз", Price: &price, Components: []assemblyComponent{
		{component: component{ProductID: rose, Quantity: 5, Batches: []batchChoice{{BatchID: newRose, Quantity: 5}}}},
		{component: component{ProductID: wrap, Quantity: 1}},
	}}
	bouquetBody := jsonObject{"recipe_id": recipeID, "name": assembly.Name, "price": price, "components": assembly.Components}
	bouquetID := readID(post("/api/bouquets", bouquetBody, seller, 200))
	want(readID(post("/api/bouquets", bouquetBody, seller, 200)), bouquetID)
	want(balance(oldRose), 3)
	want(balance(newRose), 6)
	want(balance(pack), 4)
	want(scalar("SELECT recommendation FROM bouquets WHERE id=$1", bouquetID), 425000)
	want(scalar("SELECT cost FROM bouquets WHERE id=$1", bouquetID), 250000)
	receive(rose, 1, 60000, 95000, 75000, "2026-10-03")
	want(scalar("SELECT price FROM bouquets WHERE id=$1", bouquetID), 450000)

	bouquetSalePrice, roseSalePrice := int64(480000), int64(70000)
	saleBody := jsonObject{"payment": "kaspi", "total": 620000, "lines": []saleChoice{
		{BouquetID: bouquetID, component: component{Quantity: 1}, UnitPrice: &bouquetSalePrice},
		{component: component{ProductID: rose, Quantity: 2}, UnitPrice: &roseSalePrice},
	}}
	sale := readID(post("/api/sales", saleBody, seller, 200))
	want(readID(post("/api/sales", saleBody, seller, 200)), sale)
	post("/api/sales", jsonObject{"request_id": saleBody["request_id"], "payment": "card", "lines": saleBody["lines"]}, seller, 409)
	salePath := fmt.Sprintf("/api/sales/%d", sale)
	want(balance(oldRose), 1)
	want(scalar("SELECT total FROM sales WHERE id=$1", sale), 620000)
	want(scalar("SELECT cost FROM sales WHERE id=$1", sale), 330000)
	want(scalar("SELECT price FROM bouquets WHERE id=$1", bouquetID), 450000)
	want(scalar("SELECT retail FROM products WHERE id=$1", rose), 95000)
	post(salePath+"/payment", jsonObject{"payment": "card", "version": 1}, seller, 200)
	post(salePath+"/payment", jsonObject{"payment": "cash", "version": 1}, seller, 409)
	partial := jsonObject{"version": 2, "returns": []returnChoice{{Line: 2, Quantity: 1}}}
	post(salePath+"/return", partial, seller, 403)
	post(salePath+"/return", partial, admin, 200)
	want(scalar("SELECT delta FROM sale_events WHERE sale_id=$1 AND kind='return'", sale), -70000)
	want(balance(oldRose), 2)
	post(salePath+"/return", jsonObject{"version": 3, "returns": []returnChoice{{Line: 2, Quantity: 2}}}, admin, 409)
	post(salePath+"/adjustment", jsonObject{"version": 3, "comment": "Согласованная цена", "total": 500000,
		"lines": []saleChoice{{component: component{ProductID: wrap, Quantity: 1}}}}, admin, 200)
	full := jsonObject{"version": 4, "full": true, "returns": []returnChoice{
		{Line: 1, Quantity: 1, disposition: disposition{Outcome: "dismantle", Salvage: []batchChoice{{BatchID: newRose, Quantity: 4}}}},
		{Line: 2, Quantity: 1}, {Line: 3, Quantity: 1}}}
	post(salePath+"/return", full, seller, 200)
	post(salePath+"/return", full, seller, 200)
	want(balance(oldRose), 3)
	want(balance(newRose), 10)
	want(balance(pack), 4)
	want(scalar("SELECT count(*) FROM sale_events WHERE sale_id=$1", sale), 4)
	want(scalar("SELECT refund FROM (SELECT (details->>'refund')::bigint AS refund FROM sale_events WHERE sale_id=$1 ORDER BY id DESC LIMIT 1) e", sale), 500000)
	want(scalar("SELECT count(*) FROM stock_movements WHERE reason='bouquet_loss' AND batch_id=$1", newRose), 1)
	call("GET", "/api/movements", nil, seller, 200)
	call("GET", "/api/sales", nil, seller, 200)

	manualComponentPrice := int64(80000)
	assembly.Components = []assemblyComponent{
		{component: components[0], UnitPrice: &manualComponentPrice},
		{component: components[1]},
	}
	recommendation := int64(460000)
	assembly.Recommendation = &recommendation
	assembly.Fee = 10000
	free := int64(0)
	direct := readID(post("/api/sales", jsonObject{"payment": "cash", "total": 0, "lines": []saleChoice{
		{Assembly: &assembly, component: component{Quantity: 1}, UnitPrice: &free},
	}}, seller, 200))
	want(balance(oldRose), 0)
	want(balance(newRose), 8)
	want(balance(pack), 3)
	directPath := fmt.Sprintf("/api/sales/%d/return", direct)
	post(directPath, jsonObject{"version": 1, "full": true, "returns": []returnChoice{
		{Line: 1, Quantity: 1, disposition: disposition{Outcome: "display"}}}}, seller, 200)
	ready := scalar("SELECT id FROM bouquets WHERE status='display'")
	want(scalar("SELECT price FROM bouquets WHERE id=$1", ready), price)
	want(scalar("SELECT recommendation FROM bouquets WHERE id=$1", ready), recommendation)
	want(scalar("SELECT cost FROM bouquets WHERE id=$1", ready), 226000)
	want(scalar("SELECT retail FROM products WHERE id=$1", rose), 95000)
	discardSale := readID(post("/api/sales", jsonObject{"payment": "cash", "lines": []saleChoice{
		{BouquetID: ready, component: component{Quantity: 1}},
	}}, seller, 200))
	post(fmt.Sprintf("/api/sales/%d/return", discardSale), jsonObject{"version": 1, "full": true, "returns": []returnChoice{
		{Line: 1, Quantity: 1, disposition: disposition{Outcome: "discard"}}}}, seller, 200)
	want(balance(pack), 3)

	last := readID(call("POST", "/api/products", jsonObject{"name": "Последний товар", "category": "other"}, admin, 200))
	lastBatch := receive(last, 1, 100, 300, 0, "2026-10-01")
	invalidSale := jsonObject{"payment": "cash", "lines": []saleChoice{
		{component: component{ProductID: last, Quantity: 1}}, {component: component{ProductID: rose, Quantity: 999}},
	}}
	post("/api/sales", invalidSale, seller, 409)
	negative := int64(-1)
	post("/api/sales", jsonObject{"payment": "cash", "lines": []saleChoice{
		{component: component{ProductID: last, Quantity: 1}},
		{component: component{ProductID: rose, Quantity: 1}, UnitPrice: &negative},
	}}, seller, 400)
	maxPrice := int64(maxCommerceTotal)
	post("/api/sales", jsonObject{"payment": "cash", "lines": []saleChoice{
		{component: component{ProductID: rose, Quantity: 2}, UnitPrice: &maxPrice},
	}}, seller, 400)
	want(balance(lastBatch), 1)
	statuses := make(chan int, 2)
	var concurrent sync.WaitGroup
	for range 2 {
		input := jsonObject{"request_id": key(), "payment": "cash", "lines": []saleChoice{{component: component{ProductID: last, Quantity: 1}}}}
		concurrent.Add(1)
		go func() {
			defer concurrent.Done()
			statuses <- request("POST", "/api/sales", input, seller).Code
		}()
	}
	concurrent.Wait()
	close(statuses)
	got := map[int]int{}
	for status := range statuses {
		got[status]++
	}
	if got[200] != 1 || got[409] != 1 {
		t.Fatalf("concurrent sale responses: %v", got)
	}
	want(balance(lastBatch), 0)
	want(scalar(`SELECT count(*) FROM (
		SELECT b.id FROM batches b JOIN stock_movements m ON m.batch_id=b.id
		GROUP BY b.id HAVING b.remaining<>sum(m.quantity)
	) mismatch`), 0)
	want(scalar(`SELECT count(*) FROM (
		SELECT b.id FROM bouquets b JOIN bouquet_movements m ON m.bouquet_id=b.id
		GROUP BY b.id HAVING (CASE WHEN b.status='display' THEN 1 ELSE 0 END)<>sum(m.quantity)
	) mismatch`), 0)
}
