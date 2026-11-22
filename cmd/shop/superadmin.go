package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

func resetSuperadmin(ctx context.Context, db *sql.DB, email string, input io.Reader) error {
	email = normalizeEmail(email)
	if !validEmail(email) {
		return errors.New("укажите корректный email")
	}
	password, err := io.ReadAll(io.LimitReader(input, maxPasswordChars*utf8.UTFMax+1))
	if err != nil {
		return fmt.Errorf("прочитать пароль: %w", err)
	}
	if !validPassword(string(password)) {
		return errors.New("пароль должен содержать от 6 до 72 символов")
	}
	hash, err := hashPassword(string(password))
	if err != nil {
		return fmt.Errorf("подготовить пароль: %w", err)
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO users(email,password_hash,role) VALUES($1,$2,'superadmin')
		ON CONFLICT (role) WHERE role='superadmin' DO UPDATE
		SET email=excluded.email, password_hash=excluded.password_hash, active=true
		RETURNING id`, email, hash).Scan(&id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return errors.New("этот email уже используется сотрудником")
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE user_id=$1", id); err != nil {
		return err
	}
	return tx.Commit()
}
