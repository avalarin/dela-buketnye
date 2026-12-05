package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
)

func testLoyalty(t *testing.T, db *sql.DB, request func(string, string, any, *http.Cookie) *httptest.ResponseRecorder, admin, seller *http.Cookie) {
	type object = map[string]any
	call := func(method, path string, body any, user *http.Cookie, status int, result any) {
		t.Helper()
		response := request(method, path, body, user)
		if response.Code != status {
			t.Fatalf("%s %s: %d, want %d: %s", method, path, response.Code, status, response.Body)
		}
		if result != nil {
			if err := json.Unmarshal(response.Body.Bytes(), result); err != nil {
				t.Fatal(err)
			}
		}
	}
	id := func(method, path string, body any, user *http.Cookie) int64 {
		t.Helper()
		var result struct{ ID int64 }
		call(method, path, body, user, 200, &result)
		return result.ID
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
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
	settings := func(earn, spend int, days any, confirm bool) object {
		return object{"earn_percent": earn, "spend_percent": spend, "expiry_days": days, "confirm_disable": confirm}
	}
	var missing *struct{ ID int64 }
	call("GET", "/api/clients?phone=7000000000", nil, seller, 200, &missing)
	if missing != nil {
		t.Fatal("unknown client returned a card")
	}
	client := id("POST", "/api/clients", object{"name": "Тестовый клиент", "phone": "8 (700) 000-00-00"}, seller)
	want(id("GET", "/api/clients?phone=%2B77000000000", nil, seller), client)
	otherClient := id("POST", "/api/clients", object{"name": "Другой покупатель", "phone": "77010000000"}, seller)
	var matches []struct{ ID int64 }
	call("GET", "/api/clients?q=0000", nil, seller, 200, &matches)
	want(int64(len(matches)), 2)
	want(matches[0].ID, otherClient)
	want(matches[1].ID, client)
	call("GET", "/api/clients?q="+url.QueryEscape("(701) 00"), nil, seller, 200, &matches)
	want(int64(len(matches)), 1)
	want(matches[0].ID, otherClient)
	call("GET", "/api/clients?q="+url.QueryEscape("  КЛИЕНТ  "), nil, seller, 200, &matches)
	want(int64(len(matches)), 1)
	want(matches[0].ID, client)
	call("GET", "/api/clients?q=7777", nil, seller, 200, &matches)
	want(int64(len(matches)), 0)
	call("POST", "/api/clients", object{"name": "Дубликат", "phone": "7000000000"}, seller, 409, nil)
	call("GET", "/api/clients", nil, nil, 401, nil)
	call("PUT", "/api/loyalty", settings(5, 20, 10, false), seller, 403, nil)
	call("GET", "/api/loyalty/journal", nil, seller, 403, nil)
	call("GET", "/api/reports", nil, seller, 403, nil)
	call("PUT", "/api/loyalty", settings(5, 20, 0, false), admin, 400, nil)
	call("PUT", "/api/loyalty", settings(100, 20, 20, false), admin, 200, nil)

	product := id("POST", "/api/products", object{"name": "Товар этапа 4", "category": "flower"}, admin)
	receipt := id("POST", "/api/receipts", object{"reference": "Этап 4", "received": "2026-11-01",
		"lines": []object{{"product_id": product, "quantity": 100, "cost": 40000, "retail": 109900}}}, admin)
	id("POST", fmt.Sprintf("/api/receipts/%d/post", receipt), object{"version": 1}, admin)
	var seq int
	key := func() string { seq++; return fmt.Sprintf("d0000000-0000-0000-0000-%012d", seq) }
	sale := func(client, points, qty int64) object {
		return object{"request_id": key(), "client_id": client, "bonus_spend": points, "payment": "cash",
			"lines": []object{{"product_id": product, "quantity": qty}}}
	}
	refund := func(sale, version, quantity int64, full bool, user *http.Cookie) {
		t.Helper()
		id("POST", fmt.Sprintf("/api/sales/%d/return", sale), object{"request_id": key(), "version": version,
			"full": full, "returns": []object{{"line": 1, "quantity": quantity}}}, user)
	}
	balance := func(id int64) int64 {
		t.Helper()
		var result struct{ Balance int64 }
		call("GET", fmt.Sprintf("/api/clients/%d", id), nil, seller, 200, &result)
		return result.Balance
	}
	long := id("POST", "/api/sales", sale(client, 0, 1), seller)
	call("PUT", "/api/loyalty", settings(100, 20, 10, false), admin, 200, nil)
	short := id("POST", "/api/sales", sale(client, 0, 1), seller)
	want(scalar("SELECT count(*) FROM bonus_lots a, bonus_lots b WHERE a.earned_sale=$1 AND b.earned_sale=$2 AND a.expires_at>b.expires_at", long, short), 1)
	call("PUT", "/api/loyalty", settings(5, 20, 10, false), admin, 200, nil)
	call("POST", "/api/sales", sale(client, 250, 1), seller, 400, nil)
	call("POST", "/api/sales", sale(0, 1, 1), seller, 400, nil)
	body := sale(client, 200, 1)
	purchase := id("POST", "/api/sales", body, seller)
	want(id("POST", "/api/sales", body, seller), purchase)
	want(scalar("SELECT bonus_earned FROM sales WHERE id=$1", purchase), 44)
	want(scalar("SELECT l.earned_sale FROM bonus_spends s JOIN bonus_lots l ON s.lot_id=l.id WHERE s.sale_id=$1", purchase), short)
	want(balance(client), 2042)
	refund(purchase, 1, 1, true, seller)
	want(balance(client), 2198)
	want(scalar("SELECT (details->>'cash_refund')::bigint FROM sale_events WHERE sale_id=$1", purchase), 89900)
	want(scalar("SELECT count(*) FROM bonus_journal r JOIN bonus_spends s ON r.sale_id=s.sale_id AND r.expires_at=s.expires_at WHERE r.sale_id=$1 AND r.kind='restore'", purchase), 1)
	partial := id("POST", "/api/sales", sale(client, 201, 2), seller)
	refund(partial, 1, 1, false, admin)
	want(scalar("SELECT bonus_remaining FROM sales WHERE id=$1", partial), 101)
	want(scalar("SELECT earned_remaining FROM sales WHERE id=$1", partial), 50)
	refund(partial, 2, 1, true, seller)
	want(balance(client), 2198)

	expiredSpend := id("POST", "/api/sales", sale(client, 200, 1), seller)
	exec("UPDATE bonus_spends SET expires_at=now()-interval '1 second' WHERE sale_id=$1", expiredSpend)
	exec("UPDATE bonus_lots SET expires_at=now()-interval '1 second' WHERE earned_sale=$1", short)
	want(balance(client), 1143)
	refund(expiredSpend, 1, 1, true, seller)
	want(balance(client), 1099)
	call("PUT", "/api/loyalty", settings(5, 20, nil, false), admin, 409, nil)
	call("PUT", "/api/loyalty", settings(5, 20, nil, true), admin, 200, nil)
	call("PUT", "/api/loyalty", settings(5, 20, nil, true), admin, 200, nil)
	want(scalar("SELECT count(*) FROM bonus_journal WHERE kind='disable_expiry'"), 1)
	want(scalar("SELECT count(*) FROM bonus_lots WHERE client_id=$1 AND remaining>0 AND expires_at IS NOT NULL", client), 0)
	permanent := id("POST", "/api/sales", sale(client, 0, 1), seller)
	call("PUT", "/api/loyalty", settings(5, 20, 5, false), admin, 200, nil)
	newEarn := id("POST", "/api/sales", sale(client, 0, 1), seller)
	want(scalar("SELECT count(*) FROM bonus_lots WHERE earned_sale=$1 AND expires_at IS NULL", permanent), 1)
	want(scalar("SELECT count(*) FROM bonus_lots WHERE earned_sale=$1 AND expires_at IS NOT NULL", newEarn), 1)
	preferred := id("POST", "/api/sales", sale(client, 10, 1), seller)
	want(scalar("SELECT l.earned_sale FROM bonus_spends s JOIN bonus_lots l ON s.lot_id=l.id WHERE s.sale_id=$1", preferred), newEarn)

	debtClient := id("POST", "/api/clients", object{"name": "Тест долга", "phone": "77000000001"}, seller)
	old := id("POST", "/api/sales", sale(debtClient, 0, 1), seller)
	two := []object{sale(debtClient, 54, 1), sale(debtClient, 54, 1)}
	call("PUT", "/api/loyalty", settings(0, 20, 5, false), admin, 200, nil)
	var wg sync.WaitGroup
	statuses := make(chan int, len(two))
	for _, payload := range two {
		wg.Add(1)
		go func() {
			defer wg.Done()
			statuses <- request("POST", "/api/sales", payload, seller).Code
		}()
	}
	wg.Wait()
	close(statuses)
	var accepted int
	for status := range statuses {
		switch status {
		case 200:
			accepted++
		case 409:
		default:
			t.Fatalf("unexpected concurrent response: %d", status)
		}
	}
	want(int64(accepted), 1)
	refund(old, 1, 1, true, seller)
	want(balance(debtClient), -54)
	var clients []struct {
		ID, Balance int64
		Phone       string
	}
	call("GET", "/api/clients", nil, seller, 200, &clients)
	var foundDebtClient bool
	for _, client := range clients {
		if client.ID == debtClient {
			foundDebtClient = true
			want(client.Balance, -54)
			if client.Phone != "77000000001" {
				t.Fatal("incorrect client phone")
			}
			break
		}
	}
	if len(clients) != 3 || !foundDebtClient {
		t.Fatalf("unexpected client list: %+v", clients)
	}
	for i := range 10 {
		id("POST", "/api/clients", object{"name": fmt.Sprintf("Группа проверки %d", i), "phone": fmt.Sprintf("77987654%03d", i)}, seller)
	}
	call("GET", "/api/clients?q=987654", nil, seller, 200, &matches)
	want(int64(len(matches)), 10)
	id("POST", "/api/clients", object{"name": "Группа проверки 10", "phone": "77987654010"}, seller)
	call("GET", "/api/clients?q=987654", nil, seller, 422, nil)
	call("GET", "/api/clients?q="+url.QueryEscape("Группа проверки"), nil, seller, 422, nil)
	call("GET", "/api/clients", nil, seller, 200, &clients)
	want(int64(len(clients)), 14)
	call("PUT", "/api/loyalty", settings(5, 20, 5, false), admin, 200, nil)
	id("POST", "/api/sales", sale(debtClient, 0, 1), seller)
	want(balance(debtClient), 0)

	adjusted := id("POST", "/api/sales", sale(client, 200, 1), seller)
	id("POST", fmt.Sprintf("/api/sales/%d/adjustment", adjusted), object{
		"request_id": key(), "version": 1, "total": 15050, "comment": "Исправление цены",
	}, admin)
	want(scalar("SELECT bonus_remaining FROM sales WHERE id=$1", adjusted), 150)
	want(scalar("SELECT earned_remaining FROM sales WHERE id=$1", adjusted), 0)
	want(scalar("SELECT (details->>'bonus_restored')::bigint FROM sale_events WHERE sale_id=$1", adjusted), 50)
	refund(adjusted, 2, 1, true, seller)
	want(scalar("SELECT (details->>'cash_refund')::bigint FROM sale_events WHERE sale_id=$1 AND kind='return'", adjusted), 50)

	anonymous := id("POST", "/api/sales", sale(0, 0, 1), seller)
	want(scalar("SELECT count(*) FROM bonus_journal WHERE sale_id=$1", anonymous), 0)
	// Put the selected sale and its refund into a period free of other commerce.
	exec("UPDATE sales SET created_at='2024-01-12T05:00:00Z' WHERE id=$1", purchase)
	exec("UPDATE sale_events SET created_at='2024-01-13T05:00:00Z' WHERE sale_id=$1", purchase)
	batch := scalar("SELECT id FROM batches WHERE product_id=$1", product)
	id("POST", "/api/writeoffs", object{"batch_id": batch, "quantity": 2, "reason": "shortage", "comment": "Тест", "request_id": key()}, seller)
	exec("UPDATE stock_movements SET created_at='2024-01-13T05:00:00Z' WHERE batch_id=$1 AND reason='shortage'", batch)
	type loss struct{ Quantity, Cost int64 }
	type report struct {
		Revenue, Profit, Checks int64
		Average                 *int64
		Writeoffs               []loss
	}
	var turnover report
	call("GET", "/api/reports?from=2024-01-12&to=2024-01-12", nil, admin, 200, &turnover)
	want(turnover.Revenue, 89900)
	want(turnover.Profit, 49900)
	want(turnover.Checks, 1)
	if turnover.Average == nil {
		t.Fatal("average missing")
	}
	want(*turnover.Average, 89900)
	turnover = report{}
	call("GET", "/api/reports?from=2024-01-13&to=2024-01-13", nil, admin, 200, &turnover)
	want(turnover.Revenue, -89900)
	want(turnover.Profit, -49900)
	want(turnover.Checks, 0)
	if turnover.Average != nil || len(turnover.Writeoffs) != 1 {
		t.Fatalf("unexpected report: %+v", turnover)
	}
	want(turnover.Writeoffs[0].Quantity, 2)
	want(turnover.Writeoffs[0].Cost, 80000)
	call("GET", "/api/reports?from=2024-01-13&to=2024-01-12", nil, admin, 400, nil)
	t.Run("opening balance", func(t *testing.T) {
		imported := id("POST", "/api/clients", object{"name": "Клиент переноса", "phone": "77000000009"}, seller)
		exec("INSERT INTO bonus_lots(client_id,remaining) VALUES($1,80)", imported)
		exec("INSERT INTO bonus_journal(client_id,kind,amount) VALUES($1,'opening_balance',80)", imported)
		want(balance(imported), 80)
		spent := id("POST", "/api/sales", sale(imported, 60, 1), seller)
		want(scalar("SELECT bonus_spent FROM sales WHERE id=$1", spent), 60)
		refund(spent, 1, 1, true, seller)
		want(balance(imported), 80)
		want(scalar("SELECT sum(remaining) FROM bonus_lots WHERE client_id=$1 AND earned_sale IS NULL", imported), 80)
	})
	t.Run("admin contacts and manual points", func(t *testing.T) {
		cardID := id("POST", "/api/clients", object{"name": "Новая карточка", "phone": "77088880001"}, seller)
		path := fmt.Sprintf("/api/clients/%d", cardID)
		contacts := object{"name": "  Новое имя  ", "phone": "8 (708) 888-00-02", "contact_version": 1}
		call("PUT", path, contacts, nil, 401, nil)
		call("PUT", path, contacts, seller, 403, nil)
		call("PUT", path, object{"name": " ", "phone": "77088880002", "contact_version": 1}, admin, 400, nil)
		call("PUT", path, object{"name": "Имя", "phone": "oops", "contact_version": 1}, admin, 400, nil)
		call("PUT", path, object{"name": "Имя", "phone": "77010000000", "contact_version": 1}, admin, 409, nil)
		var changed struct {
			ID, Balance int64
			Name, Phone string
			Version     int64 `json:"contact_version"`
		}
		call("PUT", path, contacts, admin, 200, &changed)
		if changed.ID != cardID || changed.Phone != "77088880002" || changed.Name != "Новое имя" || changed.Version != 2 {
			t.Fatalf("contacts: %+v", changed)
		}
		call("PUT", path, contacts, admin, 200, &changed)
		want(changed.Version, 2)
		call("PUT", path, object{"name": "Устаревшее имя", "phone": changed.Phone, "contact_version": 1}, admin, 409, nil)
		want(id("GET", "/api/clients?phone=77088880002", nil, seller), cardID)
		bonuses := path + "/bonuses"
		adjust := func(amount int64, reason string) object {
			return object{"request_id": key(), "amount": amount, "reason": reason}
		}
		credit := adjust(80, "  Проверка начисления  ")
		call("POST", bonuses, credit, nil, 401, nil)
		call("POST", bonuses, credit, seller, 403, nil)
		call("POST", bonuses, adjust(0, "Причина"), admin, 400, nil)
		call("POST", bonuses, adjust(8, "  "), admin, 400, nil)
		call("POST", "/api/clients/999999999/bonuses", credit, admin, 404, nil)
		call("PUT", "/api/loyalty", settings(0, 100, nil, true), admin, 200, nil)
		call("POST", bonuses, credit, admin, 200, &changed)
		call("POST", bonuses, credit, admin, 200, &changed)
		want(changed.Balance, 80)
		credit["reason"] = "Другая причина"
		call("POST", bonuses, credit, admin, 409, nil)
		want(scalar("SELECT count(*) FROM bonus_journal WHERE client_id=$1 AND reason='Проверка начисления' AND amount=80 AND author_id IS NOT NULL AND sale_id IS NULL", cardID), 1)
		call("PUT", "/api/loyalty", settings(0, 100, 10, false), admin, 200, nil)
		call("POST", bonuses, adjust(30, "Десять дней"), admin, 200, nil)
		call("POST", bonuses, adjust(-111, "Сверх остатка"), admin, 409, nil)
		want(balance(cardID), 110)
		debit := adjust(-25, "Проверка списания")
		call("POST", bonuses, debit, admin, 200, &changed)
		call("POST", bonuses, debit, admin, 200, &changed)
		want(changed.Balance, 85)
		want(scalar("SELECT sum(remaining) FROM bonus_lots WHERE client_id=$1 AND expires_at IS NOT NULL", cardID), 5)
		want(scalar("SELECT sum(remaining) FROM bonus_lots WHERE client_id=$1 AND expires_at IS NULL", cardID), 80)
		var history []struct {
			Reason, Kind string
			Author       *string
			Amount       int64
		}
		call("GET", "/api/loyalty/journal", nil, admin, 200, &history)
		if history[0].Kind != "manual_debit" || history[0].Reason != "Проверка списания" || history[0].Amount != -25 || history[0].Author == nil {
			t.Fatalf("journal row: %+v", history[0])
		}
		ch := make(chan int, 2)
		for range 2 {
			op := adjust(-60, "Параллельное списание")
			go func() { ch <- request("POST", bonuses, op, admin).Code }()
		}
		x, y := <-ch, <-ch
		if !(x == 200 && y == 409 || x == 409 && y == 200) {
			t.Fatalf("concurrent debits: %d %d", x, y)
		}
		want(balance(cardID), 25)
		want(scalar("SELECT count(*) FROM bonus_journal WHERE client_id=$1", cardID), 4)
		// A posted sale can use and restore a manually awarded lot.
		purchase := id("POST", "/api/sales", sale(cardID, 20, 1), seller)
		want(balance(cardID), 5)
		refund(purchase, 1, 1, true, seller)
		want(balance(cardID), 25)
		exec("UPDATE clients SET debt=50 WHERE id=$1", cardID)
		call("POST", bonuses, adjust(35, "Погашение долга"), admin, 200, &changed)
		want(changed.Balance, 10)
		want(scalar("SELECT debt FROM clients WHERE id=$1", cardID), 0)
	})

}
