package main

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/mail"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const sessionCookie = "__Host-session"
const sessionTTL = 12 * time.Hour

type user struct {
	ID     int64  `json:"id"`
	Email  string `json:"email"`
	Role   string `json:"role"`
	Active bool   `json:"active"`
}

type credentials struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	Role     string `json:"role,omitempty"`
}

func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if value != nil {
		_ = json.NewEncoder(w).Encode(value)
	}
}
func fail(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}
func read(w http.ResponseWriter, r *http.Request, value any) bool {
	return readLimit(w, r, value, 8192)
}
func readLimit(w http.ResponseWriter, r *http.Request, value any, limit int64) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	if decoder.Decode(value) != nil || decoder.Decode(new(any)) != io.EOF {
		fail(w, 400, "Некорректные данные запроса")
		return false
	}
	return true
}
func normalizeEmail(email string) string { return strings.ToLower(strings.TrimSpace(email)) }
func validEmail(email string) bool {
	addr, err := mail.ParseAddress(email)
	return len(email) <= 254 && err == nil && addr.Address == email
}
func staffRole(role string) bool { return role == "admin" || role == "seller" }

func cookie(value string, maxAge int) *http.Cookie {
	return &http.Cookie{Name: sessionCookie, Value: value, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: maxAge}
}

func tokenHash(r *http.Request) ([]byte, bool) {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(c.Value)
	if err != nil || len(raw) != 32 {
		return nil, false
	}
	hash := sha256.Sum256(raw)
	return hash[:], true
}

func (s *server) login(w http.ResponseWriter, r *http.Request) {
	var input credentials
	if !read(w, r, &input) {
		return
	}
	input.Email = normalizeEmail(input.Email)
	denied := func() { fail(w, 401, "Неверный email или пароль") }
	if !validEmail(input.Email) || input.Password == "" || utf8.RuneCountInString(input.Password) > maxPasswordChars {
		denied()
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	var u user
	var passwordHash string
	err = tx.QueryRowContext(ctx, "SELECT id,email,role,active,password_hash FROM users WHERE email=$1 FOR UPDATE", input.Email).
		Scan(&u.ID, &u.Email, &u.Role, &u.Active, &passwordHash)
	if errors.Is(err, sql.ErrNoRows) {
		_ = passwordMatches(dummyHash, input.Password)
		denied()
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	if !passwordMatches(passwordHash, input.Password) || !u.Active {
		denied()
		return
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		internal(w, err)
		return
	}
	hash := sha256.Sum256(raw[:])
	if previous, ok := tokenHash(r); ok {
		if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash=$1 AND user_id=$2", previous, u.ID); err != nil {
			internal(w, err)
			return
		}
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE expires_at<=now()"); err != nil {
		internal(w, err)
		return
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO sessions VALUES ($1,$2,$3)", hash[:], u.ID, time.Now().Add(sessionTTL)); err != nil {
		internal(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		internal(w, err)
		return
	}
	http.SetCookie(w, cookie(base64.RawURLEncoding.EncodeToString(raw[:]), int(sessionTTL.Seconds())))
	reply(w, 200, u)
}

func (s *server) logout(w http.ResponseWriter, r *http.Request) {
	if hash, ok := tokenHash(r); ok {
		if _, err := s.db.ExecContext(r.Context(), "DELETE FROM sessions WHERE token_hash=$1", hash); err != nil {
			internal(w, err)
			return
		}
	}
	http.SetCookie(w, cookie("", -1))
	reply(w, 204, nil)
}

func (s *server) authorize(role string, next func(http.ResponseWriter, *http.Request, user)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		hash, ok := tokenHash(r)
		if !ok {
			fail(w, 401, "Войдите в аккаунт")
			return
		}
		var u user
		err := s.db.QueryRowContext(r.Context(), `
			SELECT u.id,u.email,u.role,u.active FROM sessions s JOIN users u ON u.id=s.user_id
			WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active`, hash).Scan(&u.ID, &u.Email, &u.Role, &u.Active)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 401, "Сеанс завершён. Войдите снова")
			return
		}
		if err != nil {
			internal(w, err)
			return
		}
		if role != "" && u.Role != role && u.Role != "superadmin" {
			fail(w, 403, "Недостаточно прав")
			return
		}
		next(w, r, u)
	}
}

func (s *server) users(w http.ResponseWriter, r *http.Request, _ user) {
	rows, err := s.db.QueryContext(r.Context(), "SELECT id,email,role,active FROM users ORDER BY email")
	if err != nil {
		internal(w, err)
		return
	}
	defer rows.Close()
	users := []user{}
	for rows.Next() {
		var u user
		if err := rows.Scan(&u.ID, &u.Email, &u.Role, &u.Active); err != nil {
			internal(w, err)
			return
		}
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, users)
}

func (s *server) createUser(w http.ResponseWriter, r *http.Request, _ user) {
	var input credentials
	if !read(w, r, &input) {
		return
	}
	input.Email = normalizeEmail(input.Email)
	if !validEmail(input.Email) || !validPassword(input.Password) || !staffRole(input.Role) {
		fail(w, 400, "Укажите корректный email, роль сотрудника и пароль от 6 до 72 символов")
		return
	}
	hash, err := hashPassword(input.Password)
	if err != nil {
		internal(w, err)
		return
	}
	var u user
	err = s.db.QueryRowContext(r.Context(), `
		INSERT INTO users(email,password_hash,role) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING
		RETURNING id,email,role,active`, input.Email, hash, input.Role).Scan(&u.ID, &u.Email, &u.Role, &u.Active)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 409, "Сотрудник с таким email уже существует")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, 201, u)
}

type userUpdate struct {
	Role     *string `json:"role"`
	Password *string `json:"password"`
	Active   *bool   `json:"active"`
}

func (s *server) updateUser(w http.ResponseWriter, r *http.Request, _ user) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Сотрудник не найден")
		return
	}
	var input userUpdate
	if !read(w, r, &input) {
		return
	}
	if (input.Role == nil && input.Password == nil && input.Active == nil) ||
		(input.Role != nil && !staffRole(*input.Role)) ||
		(input.Password != nil && !validPassword(*input.Password)) {
		fail(w, 400, "Укажите изменения, роль сотрудника и пароль от 6 до 72 символов, если его нужно сменить")
		return
	}
	var hash *string
	if input.Password != nil {
		data, err := hashPassword(*input.Password)
		if err != nil {
			internal(w, err)
			return
		}
		hash = &data
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()
	var u user
	err = tx.QueryRowContext(ctx, `
		UPDATE users SET role=coalesce($2,role), password_hash=coalesce($3,password_hash), active=coalesce($4,active)
		WHERE id=$1 AND role<>'superadmin' RETURNING id,email,role,active`, id, input.Role, hash, input.Active).
		Scan(&u.ID, &u.Email, &u.Role, &u.Active)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "Изменяемый сотрудник не найден")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	if !u.Active || hash != nil {
		if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE user_id=$1", id); err != nil {
			internal(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, u)
}

type shopSettings struct {
	Timezone string `json:"timezone"`
	Currency string `json:"currency"`
	Markup   string `json:"markup"`
}

func (s *server) shop(w http.ResponseWriter, r *http.Request, _ user) {
	settings := shopSettings{Currency: "KZT"}
	ctx := r.Context()
	if r.Method == "PUT" {
		var input struct {
			Timezone string  `json:"timezone"`
			Markup   *string `json:"markup"`
		}
		if !read(w, r, &input) {
			return
		}
		if _, err := time.LoadLocation(input.Timezone); err != nil || input.Timezone == "" || input.Timezone == "Local" || len(input.Timezone) > 128 {
			fail(w, 400, "Выберите действительный часовой пояс IANA")
			return
		}
		if input.Markup != nil && !validMarkup(*input.Markup) {
			fail(w, 400, "Введите наценку от −100 до 10000% с точностью до четырёх знаков")
			return
		}
		if err := s.db.QueryRowContext(ctx, "UPDATE shop SET timezone=$1, markup=coalesce($2::numeric, markup) WHERE singleton RETURNING timezone, trim_scale(markup)::text", input.Timezone, input.Markup).Scan(&settings.Timezone, &settings.Markup); err != nil {
			internal(w, err)
			return
		}
	} else if err := s.db.QueryRowContext(ctx, "SELECT timezone, trim_scale(markup)::text FROM shop WHERE singleton").Scan(&settings.Timezone, &settings.Markup); err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, settings)
}
