package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type loyaltySettings struct {
	EarnPercent    int64 `json:"earn_percent"`
	SpendPercent   int64 `json:"spend_percent"`
	ExpiryDays     *int  `json:"expiry_days"`
	ConfirmDisable bool  `json:"confirm_disable,omitempty"`
}

func (c commerceTx) lockCommerce() error {
	_, err := c.tx.ExecContext(c.ctx, `SELECT pg_advisory_xact_lock(hashtextextended(current_schema()||':commerce',0))`)
	return err
}

func (c commerceTx) loyaltySettings() (loyaltySettings, error) {
	var settings loyaltySettings
	err := c.tx.QueryRowContext(c.ctx, `SELECT earn_percent,spend_percent,expiry_days FROM loyalty_settings`).
		Scan(&settings.EarnPercent, &settings.SpendPercent, &settings.ExpiryDays)
	return settings, err
}

func (c commerceTx) expireBonuses() error {
	_, err := c.tx.ExecContext(c.ctx, `WITH expired AS (
 UPDATE bonus_lots SET expired=expired+remaining,remaining=0
 FROM (SELECT id,remaining AS amount FROM bonus_lots WHERE remaining>0 AND expires_at<=statement_timestamp()) due
 WHERE bonus_lots.id=due.id RETURNING client_id,earned_sale,due.amount,expires_at
 ) INSERT INTO bonus_journal(client_id,sale_id,kind,amount,expires_at)
 SELECT client_id,earned_sale,'expire',-amount,expires_at FROM expired`)
	return err
}

func (c commerceTx) journal(client, sale int64, kind string, amount int64, expires *time.Time) error {
	_, err := c.tx.ExecContext(c.ctx, `INSERT INTO bonus_journal(client_id,sale_id,author_id,kind,amount,expires_at)
 VALUES(nullif($1::bigint,0),nullif($2::bigint,0),nullif($3::bigint,0),$4,$5,$6)`, client, sale, c.author.ID, kind, amount, expires)
	return err
}

type bonusLot struct {
	id, remaining, expired int64
	earnedSale             *int64
	expires                *time.Time
}

func (c commerceTx) bonusLots(client int64) ([]bonusLot, error) {
	rows, err := c.tx.QueryContext(c.ctx, `SELECT id,remaining,expired,earned_sale,expires_at FROM bonus_lots
 WHERE client_id=$1 AND (remaining>0 OR expired>0) ORDER BY expires_at NULLS LAST,id`, client)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var lots []bonusLot
	for rows.Next() {
		var lot bonusLot
		if err := rows.Scan(&lot.id, &lot.remaining, &lot.expired, &lot.earnedSale, &lot.expires); err != nil {
			return nil, err
		}
		lots = append(lots, lot)
	}
	return lots, rows.Err()
}

func (c commerceTx) changeLot(id, remaining, expired int64) error {
	_, err := c.tx.ExecContext(c.ctx, `UPDATE bonus_lots SET remaining=remaining+$2,expired=expired+$3 WHERE id=$1`, id, remaining, expired)
	return err
}

func (c commerceTx) debitBonuses(client, sale, amount int64) error {
	return c.consumeBonuses(client, amount, func(lot bonusLot, part int64) error {
		if _, err := c.tx.ExecContext(c.ctx, `INSERT INTO bonus_spends(sale_id,lot_id,remaining,expires_at) VALUES($1,$2,$3,$4)`,
			sale, lot.id, part, lot.expires); err != nil {
			return err
		}
		return c.journal(client, sale, "spend", -part, lot.expires)
	})
}

func (c commerceTx) consumeBonuses(client, amount int64, onSpend func(bonusLot, int64) error) error {
	lots, err := c.bonusLots(client)
	if err != nil {
		return err
	}
	for _, lot := range lots {
		part := min(amount, lot.remaining)
		if part == 0 {
			continue
		}
		if err := c.changeLot(lot.id, -part, 0); err != nil {
			return err
		}
		if onSpend != nil {
			if err := onSpend(lot, part); err != nil {
				return err
			}
		}
		amount -= part
		if amount == 0 {
			break
		}
	}
	if amount != 0 {
		return conflict("Недостаточно бонусов")
	}
	return nil
}

func (c commerceTx) addBonusLot(client int64, earnedSale *int64, amount int64, expiry *time.Time) error {
	_, err := c.tx.ExecContext(c.ctx, `INSERT INTO bonus_lots(client_id,earned_sale,remaining,expires_at) VALUES($1,$2,$3,$4)`,
		client, earnedSale, amount, expiry)
	return err
}

func (c commerceTx) earnBonuses(client, sale, amount int64, days *int, kind string) error {
	if amount == 0 {
		return nil
	}
	expires, err := c.bonusExpiry(days)
	if err != nil {
		return err
	}
	if err := c.addBonusLot(client, &sale, amount, expires); err != nil {
		return err
	}
	if err := c.journal(client, sale, kind, amount, expires); err != nil {
		return err
	}
	return c.settleBonusDebt(client)
}

func (c commerceTx) bonusExpiry(days *int) (*time.Time, error) {
	if days == nil {
		return nil, nil
	}
	var deadline time.Time
	err := c.tx.QueryRowContext(c.ctx, `SELECT statement_timestamp()+($1::integer * interval '24 hours')`, *days).Scan(&deadline)
	return &deadline, err
}

func (c commerceTx) settleBonusDebt(client int64) error {
	var debt int64
	if err := c.tx.QueryRowContext(c.ctx, `SELECT debt FROM clients WHERE id=$1`, client).Scan(&debt); err != nil || debt == 0 {
		return err
	}
	lots, err := c.bonusLots(client)
	if err != nil {
		return err
	}
	for _, lot := range lots {
		part := min(lot.remaining, debt)
		if part == 0 {
			continue
		}
		if err := c.changeLot(lot.id, -part, 0); err != nil {
			return err
		}
		debt -= part
		if debt == 0 {
			break
		}
	}
	_, err = c.tx.ExecContext(c.ctx, `UPDATE clients SET debt=$2 WHERE id=$1`, client, debt)
	return err
}

func (c commerceTx) reverseBonuses(client, sale, amount int64) error {
	if amount == 0 {
		return nil
	}
	lots, err := c.bonusLots(client)
	if err != nil {
		return err
	}
	var charged int64
	// Expired points have already reduced the balance. Cancel them before charging active or used points.
	for _, lot := range lots {
		if lot.earnedSale == nil || *lot.earnedSale != sale {
			continue
		}
		part := min(amount, lot.expired)
		if part == 0 {
			continue
		}
		if err := c.changeLot(lot.id, 0, -part); err != nil {
			return err
		}
		amount -= part
	}
	for _, lot := range lots {
		if lot.earnedSale == nil || *lot.earnedSale != sale {
			continue
		}
		part := min(amount, lot.remaining)
		if part == 0 {
			continue
		}
		if err := c.changeLot(lot.id, -part, 0); err != nil {
			return err
		}
		amount -= part
		charged += part
	}
	if amount > 0 {
		if _, err := c.tx.ExecContext(c.ctx, `UPDATE clients SET debt=debt+$2 WHERE id=$1`, client, amount); err != nil {
			return err
		}
	}
	if err := c.journal(client, sale, "reverse", -charged-amount, nil); err != nil {
		return err
	}
	return c.settleBonusDebt(client)
}

func (c commerceTx) restoreBonuses(client, sale, amount int64, expiryEnabled bool) error {
	if amount == 0 {
		return nil
	}
	rows, err := c.tx.QueryContext(c.ctx, `SELECT s.id,s.remaining,l.earned_sale,s.expires_at FROM bonus_spends s
 JOIN bonus_lots l ON l.id=s.lot_id WHERE s.sale_id=$1 AND s.remaining>0 ORDER BY s.id`, sale)
	if err != nil {
		return err
	}
	var spends []bonusLot
	for rows.Next() {
		var part bonusLot
		if err := rows.Scan(&part.id, &part.remaining, &part.earnedSale, &part.expires); err != nil {
			rows.Close()
			return err
		}
		spends = append(spends, part)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, spend := range spends {
		part := min(amount, spend.remaining)
		if part == 0 {
			break
		}
		if _, err := c.tx.ExecContext(c.ctx, `UPDATE bonus_spends SET remaining=remaining-$2 WHERE id=$1`, spend.id, part); err != nil {
			return err
		}
		if err := c.addBonusLot(client, spend.earnedSale, part, spend.expires); err != nil {
			return err
		}
		if err := c.journal(client, sale, "restore", part, spend.expires); err != nil {
			return err
		}
		amount -= part
	}
	if err := c.expireBonuses(); err != nil {
		return err
	}
	if !expiryEnabled {
		if _, err := c.tx.ExecContext(c.ctx, `UPDATE bonus_lots SET expires_at=NULL WHERE client_id=$1 AND remaining>0 AND expires_at IS NOT NULL`, client); err != nil {
			return err
		}
	}
	return c.settleBonusDebt(client)
}

var clientPhone = regexp.MustCompile(`^[0-9]{10,15}$`)
var clientPhoneFragment = regexp.MustCompile(`^[0-9]+$`)

func stripPhoneFormatting(phone string) string {
	return strings.NewReplacer("+", "", " ", "", "-", "", "(", "", ")", "").Replace(strings.TrimSpace(phone))
}

func normalizePhone(phone string) string {
	phone = stripPhoneFormatting(phone)
	if len(phone) == 10 {
		return "7" + phone
	}
	if len(phone) == 11 && phone[0] == '8' {
		return "7" + phone[1:]
	}
	return phone
}

func (s *server) loyaltyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/clients", s.authorize("", s.clients))
	mux.HandleFunc("POST /api/clients", s.authorize("", s.clients))
	mux.HandleFunc("GET /api/clients/{id}", s.authorize("", s.client))
	mux.HandleFunc("PUT /api/clients/{id}", s.authorize("admin", s.editClient))
	mux.HandleFunc("POST /api/clients/{id}/bonuses", s.authorize("admin", s.adjustClientBonuses))
	mux.HandleFunc("GET /api/loyalty", s.authorize("", s.loyalty))
	mux.HandleFunc("PUT /api/loyalty", s.authorize("admin", s.loyalty))
	mux.HandleFunc("GET /api/loyalty/journal", s.authorize("admin", s.loyaltyJournal))
	mux.HandleFunc("GET /api/reports", s.authorize("admin", s.reports))
}

func (s *server) clients(w http.ResponseWriter, r *http.Request, _ user) {
	if r.Method == "GET" && !r.URL.Query().Has("phone") {
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		if r.URL.Query().Has("q") && (query == "" || utf8.RuneCountInString(query) > 120 || strings.ContainsRune(query, 0)) {
			fail(w, 400, "Введите имя или часть номера телефона")
			return
		}
		phone := stripPhoneFormatting(query)
		if !clientPhoneFragment.MatchString(phone) {
			phone = ""
		}
		var results []byte
		err := s.db.QueryRowContext(r.Context(), `SELECT
 CASE WHEN $1 <> '' AND count(*) > 10 THEN NULL
 ELSE coalesce(jsonb_agg(list ORDER BY name,id),'[]') END
 FROM (
 SELECT c.id,c.name,c.phone,coalesce(b.balance,0)-c.debt AS balance
 FROM clients c LEFT JOIN (
 SELECT client_id,sum(remaining) AS balance FROM bonus_lots
 WHERE remaining>0 AND (expires_at IS NULL OR expires_at>statement_timestamp()) GROUP BY client_id
 ) b ON b.client_id=c.id
 WHERE $1 = '' OR ($2 <> '' AND strpos(c.phone,$2) > 0)
 OR ($2 = '' AND strpos(lower(c.name),lower($1)) > 0)
 LIMIT CASE WHEN $1 <> '' THEN 11 END) list`, query, phone).Scan(&results)
		if err != nil {
			internal(w, err)
		} else if results == nil {
			fail(w, 422, "Найдено больше 10 клиентов. Уточните запрос")
		} else {
			reply(w, 200, json.RawMessage(results))
		}
		return
	}
	var name, phone string
	if r.Method == "POST" {
		var input struct {
			Name  string `json:"name"`
			Phone string `json:"phone"`
		}
		if !readLimit(w, r, &input, 4<<10) {
			return
		}
		name, phone = strings.TrimSpace(input.Name), input.Phone
		if !validClientName(name) {
			fail(w, 400, "Укажите имя длиной до 120 символов")
			return
		}
	} else {
		phone = r.URL.Query().Get("phone")
	}
	phone = normalizePhone(phone)
	if !clientPhone.MatchString(phone) {
		fail(w, 400, "Укажите телефон от 10 до 15 цифр")
		return
	}
	var id int64
	query := `SELECT id FROM clients WHERE phone=$1`
	args := []any{phone}
	if r.Method == "POST" {
		query = `INSERT INTO clients(phone,name) VALUES($1,$2) ON CONFLICT(phone) DO NOTHING RETURNING id`
		args = append(args, name)
	}
	err := s.db.QueryRowContext(r.Context(), query, args...).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		if r.Method == "POST" {
			fail(w, 409, "Клиент с таким телефоном уже есть")
			return
		}
		reply(w, 200, json.RawMessage("null"))
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, map[string]int64{"id": id})
}

func (s *server) client(w http.ResponseWriter, r *http.Request, u user) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	s.loyaltyTransaction(w, r, u, func(c commerceTx) (any, error) {
		return c.clientData(id)
	})
}

func (c commerceTx) clientData(id int64) (json.RawMessage, error) {
	var data []byte
	err := c.tx.QueryRowContext(c.ctx, `SELECT jsonb_build_object('id',c.id,'name',c.name,'phone',c.phone,'contact_version',c.contact_version,
 'balance',coalesce((SELECT sum(remaining) FROM bonus_lots WHERE client_id=c.id),0)-c.debt,
 'lots',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'remaining',remaining,'expires_at',expires_at)
 ORDER BY expires_at NULLS LAST,id) FROM bonus_lots WHERE client_id=c.id AND remaining>0),'[]'),
 'sales',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'created_at',s.created_at,'total',s.total,
 'cash',s.total-s.bonus_spent*100,'current',s.total+coalesce((SELECT sum(delta) FROM sale_events WHERE sale_id=s.id),0),
 'bonus_remaining',s.bonus_remaining) ORDER BY s.id DESC) FROM sales s WHERE s.client_id=c.id),'[]'),
 'journal',coalesce((SELECT jsonb_agg((to_jsonb(j)-'request_id') ORDER BY j.id DESC) FROM bonus_journal j WHERE j.client_id=c.id),'[]'))
 FROM clients c WHERE c.id=$1`, id).Scan(&data)
	return json.RawMessage(data), err
}

func (s *server) loyaltyTransaction(w http.ResponseWriter, r *http.Request, u user, operation func(commerceTx) (any, error)) {
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	c := commerceTx{ctx: r.Context(), tx: tx, author: u}
	if err = c.lockCommerce(); err == nil {
		err = c.expireBonuses()
	}
	var result any
	if err == nil {
		result, err = operation(c)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		commerceFailure(w, err)
		return
	}
	reply(w, 200, result)
}

func (s *server) loyalty(w http.ResponseWriter, r *http.Request, u user) {
	if r.Method == "GET" {
		var settings loyaltySettings
		err := s.db.QueryRowContext(r.Context(), `SELECT earn_percent,spend_percent,expiry_days FROM loyalty_settings`).
			Scan(&settings.EarnPercent, &settings.SpendPercent, &settings.ExpiryDays)
		if err != nil {
			internal(w, err)
			return
		}
		reply(w, 200, settings)
		return
	}
	var payload struct {
		EarnPercent    *int64 `json:"earn_percent"`
		SpendPercent   *int64 `json:"spend_percent"`
		ExpiryDays     *int   `json:"expiry_days"`
		ConfirmDisable bool   `json:"confirm_disable"`
	}
	if !readLimit(w, r, &payload, 4<<10) {
		return
	}
	if payload.EarnPercent == nil || payload.SpendPercent == nil {
		fail(w, 400, "Укажите процент начисления и лимит оплаты")
		return
	}
	input := loyaltySettings{EarnPercent: *payload.EarnPercent, SpendPercent: *payload.SpendPercent, ExpiryDays: payload.ExpiryDays, ConfirmDisable: payload.ConfirmDisable}
	if input.EarnPercent < 0 || input.EarnPercent > 100 || input.SpendPercent < 0 || input.SpendPercent > 100 ||
		(input.ExpiryDays != nil && (*input.ExpiryDays < 1 || *input.ExpiryDays > 36500)) {
		fail(w, 400, "Укажите целые проценты от 0 до 100 и срок от 1 до 36500 дней")
		return
	}
	s.loyaltyTransaction(w, r, u, func(c commerceTx) (any, error) {
		previous, err := c.loyaltySettings()
		if err != nil {
			return nil, err
		}
		if previous.ExpiryDays != nil && input.ExpiryDays == nil {
			if !input.ConfirmDisable {
				return nil, conflict("Подтвердите отключение сгорания")
			}
			if _, err := c.tx.ExecContext(c.ctx, `UPDATE bonus_lots SET expires_at=NULL WHERE remaining>0 AND expires_at IS NOT NULL`); err != nil {
				return nil, err
			}
			if err := c.journal(0, 0, "disable_expiry", 0, nil); err != nil {
				return nil, err
			}
		}
		_, err = c.tx.ExecContext(c.ctx, `UPDATE loyalty_settings SET earn_percent=$1,spend_percent=$2,expiry_days=$3`, input.EarnPercent, input.SpendPercent, input.ExpiryDays)
		input.ConfirmDisable = false
		return input, err
	})
}

func (s *server) loyaltyJournal(w http.ResponseWriter, r *http.Request, u user) {
	s.loyaltyTransaction(w, r, u, func(c commerceTx) (any, error) {
		var data []byte
		err := c.tx.QueryRowContext(c.ctx, `SELECT coalesce(jsonb_agg((to_jsonb(row)-'request_id') ORDER BY id DESC),'[]') FROM (
 SELECT j.*,c.name AS client,c.phone AS phone,u.email AS author FROM bonus_journal j LEFT JOIN clients c ON c.id=j.client_id
 LEFT JOIN users u ON u.id=j.author_id) row`).Scan(&data)
		return json.RawMessage(data), err
	})
}

func (s *server) expireBonusesPeriodically() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		func() {
			tx, err := s.db.BeginTx(ctx, nil)
			if err != nil {
				return
			}
			defer tx.Rollback()
			c := commerceTx{ctx: ctx, tx: tx}
			if c.lockCommerce() == nil && c.expireBonuses() == nil {
				_ = tx.Commit()
			}
		}()
		cancel()
	}
}
