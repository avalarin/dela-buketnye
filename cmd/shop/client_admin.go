package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

func validClientName(name string) bool {
	return name != "" && utf8.RuneCountInString(name) <= 120 && !strings.ContainsRune(name, 0)
}

func (s *server) editClient(w http.ResponseWriter, r *http.Request, u user) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input struct {
		Name    string `json:"name"`
		Phone   string `json:"phone"`
		Version int64  `json:"contact_version"`
	}
	if !readLimit(w, r, &input, 4<<10) {
		return
	}
	name, phone := strings.TrimSpace(input.Name), normalizePhone(input.Phone)
	if !validClientName(name) {
		fail(w, 400, "Укажите имя длиной до 120 символов")
		return
	}
	if !clientPhone.MatchString(phone) {
		fail(w, 400, "Укажите телефон от 10 до 15 цифр")
		return
	}
	if input.Version < 1 {
		fail(w, 400, "Отсутствует версия контактов")
		return
	}
	s.loyaltyTransaction(w, r, u, func(c commerceTx) (any, error) {
		var oldName, oldPhone string
		var version int64
		if err := c.tx.QueryRowContext(c.ctx, `SELECT name,phone,contact_version FROM clients WHERE id=$1 FOR UPDATE`, id).Scan(&oldName, &oldPhone, &version); err != nil {
			return nil, err
		}
		if oldName != name || oldPhone != phone {
			if version != input.Version {
				return nil, conflict("Контакты уже изменены. Откройте карточку заново и проверьте данные")
			}
			_, err := c.tx.ExecContext(c.ctx, `UPDATE clients SET name=$2,phone=$3,contact_version=contact_version+1 WHERE id=$1`, id, name, phone)
			var pg *pgconn.PgError
			if errors.As(err, &pg) && pg.Code == "23505" {
				return nil, conflict("Клиент с таким телефоном уже есть")
			}
			if err != nil {
				return nil, err
			}
		}
		return c.clientData(id)
	})
}

func (s *server) adjustClientBonuses(w http.ResponseWriter, r *http.Request, u user) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input struct {
		RequestID string `json:"request_id"`
		Amount    int64  `json:"amount"`
		Reason    string `json:"reason"`
	}
	if !readLimit(w, r, &input, 16<<10) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if !requestUUID.MatchString(input.RequestID) {
		fail(w, 400, "Некорректный номер операции")
		return
	}
	if input.Amount == 0 || input.Amount > maxCommerceTotal/100 || input.Amount < -maxCommerceTotal/100 {
		fail(w, 400, "Укажите допустимое ненулевое целое количество бонусов")
		return
	}
	if input.Reason == "" || utf8.RuneCountInString(input.Reason) > 1000 || strings.ContainsRune(input.Reason, 0) {
		fail(w, 400, "Укажите причину длиной до 1000 символов")
		return
	}
	s.loyaltyTransaction(w, r, u, func(c commerceTx) (any, error) {
		var same bool
		err := c.tx.QueryRowContext(c.ctx, `SELECT client_id=$2 AND author_id=$3 AND amount=$4 AND reason=$5 FROM bonus_journal WHERE request_id=$1`, input.RequestID, id, u.ID, input.Amount, input.Reason).Scan(&same)
		if err == nil {
			if !same {
				return nil, conflict("Этот номер операции уже использован")
			}
			return c.clientData(id)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		var clientID int64
		if err := c.tx.QueryRowContext(c.ctx, `SELECT id FROM clients WHERE id=$1 FOR UPDATE`, id).Scan(&clientID); err != nil {
			return nil, err
		}
		kind := "manual_credit"
		var expires *time.Time
		if input.Amount > 0 {
			settings, err := c.loyaltySettings()
			if err != nil {
				return nil, err
			}
			expires, err = c.bonusExpiry(settings.ExpiryDays)
			if err != nil {
				return nil, err
			}
			if err := c.addBonusLot(id, nil, input.Amount, expires); err != nil {
				return nil, err
			}
			if err := c.settleBonusDebt(id); err != nil {
				return nil, err
			}
		} else {
			kind = "manual_debit"
			if err := c.consumeBonuses(id, -input.Amount, nil); err != nil {
				return nil, err
			}
		}
		if _, err := c.tx.ExecContext(c.ctx, `INSERT INTO bonus_journal(client_id,author_id,kind,amount,expires_at,reason,request_id)
            VALUES($1,$2,$3,$4,$5,$6,$7)`, id, u.ID, kind, input.Amount, expires, input.Reason, input.RequestID); err != nil {
			return nil, err
		}
		return c.clientData(id)
	})
}
