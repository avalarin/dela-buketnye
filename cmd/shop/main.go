package main

import (
	"bytes"
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"sync/atomic"
	"time"
	_ "time/tzdata"

	"dela-buketnye/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

//go:embed public
var assets embed.FS

type server struct {
	db                           *sql.DB
	origin                       string
	requests, failures, duration atomic.Uint64
}

func main() {
	db, err := sql.Open("pgx", os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(8)
	db.SetMaxIdleConns(4)
	if len(os.Args) > 1 {
		if os.Args[1] == "reset-superadmin" {
			if len(os.Args) != 3 {
				log.Fatal("использование: shop reset-superadmin EMAIL")
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if err := resetSuperadmin(ctx, db, os.Args[2], os.Stdin); err != nil {
				log.Fatal(err)
			}
			fmt.Println("Аккаунт суперадминистратора сохранён.")
			return
		}
		if os.Args[1] != "migrate" {
			log.Fatal("unknown command")
		}
		goose.SetBaseFS(migrations.Files)
		if err := goose.SetDialect("postgres"); err != nil {
			log.Fatal(err)
		}
		if err := goose.Up(db, "."); err != nil {
			log.Fatal(err)
		}
		return
	}
	s := &server{
		db: db, origin: os.Getenv("PUBLIC_ORIGIN"),
	}
	if s.origin == "" {
		log.Fatal("PUBLIC_ORIGIN is required")
	}
	go s.expireBonusesPeriodically()
	srv := &http.Server{
		Addr: ":8080", Handler: s.routes(), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 60 * time.Second,
	}
	log.Fatal(srv.ListenAndServe())
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var exists bool
		err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM shop WHERE singleton)").Scan(&exists)
		if err != nil || !exists {
			fail(w, 503, "База данных недоступна")
			return
		}
		reply(w, 200, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /metrics", s.metrics)
	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/logout", s.logout)
	mux.HandleFunc("GET /api/me", s.authorize("", func(w http.ResponseWriter, _ *http.Request, u user) { reply(w, 200, u) }))
	mux.HandleFunc("GET /api/users", s.authorize("superadmin", s.users))
	mux.HandleFunc("POST /api/users", s.authorize("superadmin", s.createUser))
	mux.HandleFunc("PATCH /api/users/{id}", s.authorize("superadmin", s.updateUser))
	mux.HandleFunc("GET /api/shop", s.authorize("admin", s.shop))
	mux.HandleFunc("PUT /api/shop", s.authorize("admin", s.shop))
	s.stockRoutes(mux)
	s.commerceRoutes(mux)
	s.loyaltyRoutes(mux)
	s.categoryRoutes(mux)
	mux.HandleFunc("GET /api/", func(w http.ResponseWriter, _ *http.Request) { fail(w, 404, "Запрос не найден") })
	public, _ := fs.Sub(assets, "public")
	mux.Handle("GET /", http.FileServer(http.FS(public)))
	index, err := fs.ReadFile(public, "index.html")
	if err != nil {
		panic(err)
	}
	for _, path := range []string{"/clients", "/clients/{id}", "/loyalty", "/reports", "/shop", "/staff", "/categories", "/products", "/receipts", "/receipts/{draft}", "/batches", "/inventory", "/movements", "/recipes", "/recipes/{recipe}", "/bouquets", "/bouquets/{bouquet}", "/bouquets/new/{recipe}", "/sales", "/sales/{sale}", "/sales/{sale}/{action}"} {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(index))
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if r.Method != "GET" && r.Method != "HEAD" && r.Header.Get("Origin") != s.origin {
			fail(w, 403, "Запрос с другого сайта запрещён")
			return
		}
		if r.URL.Path == "/metrics" {
			mux.ServeHTTP(w, r)
			return
		}
		status := &responseStatus{ResponseWriter: w, code: 200}
		start := time.Now()
		mux.ServeHTTP(status, r)
		s.requests.Add(1)
		s.duration.Add(uint64(time.Since(start)))
		if status.code >= 500 {
			s.failures.Add(1)
		}
	})
}

type responseStatus struct {
	http.ResponseWriter
	code int
}

func (r *responseStatus) WriteHeader(code int) {
	r.code = code
	r.ResponseWriter.WriteHeader(code)
}

func (s *server) metrics(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	up := 1
	var backup float64
	var connections int
	if err := s.db.QueryRowContext(ctx, "SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()), coalesce((SELECT extract(epoch FROM last_success) FROM operations WHERE name='backup'), 0)").Scan(&connections, &backup); err != nil {
		up = 0
	}
	fmt.Fprintf(w, "shop_database_up %d\nshop_database_connections %d\nshop_backup_last_success_timestamp_seconds %f\nshop_http_requests_total %d\nshop_http_errors_total %d\nshop_http_request_duration_seconds_sum %f\nshop_http_request_duration_seconds_count %d\n",
		up, connections, backup, s.requests.Load(), s.failures.Load(), float64(s.duration.Load())/float64(time.Second), s.requests.Load())
}

func internal(w http.ResponseWriter, err error) {
	if !errors.Is(err, context.Canceled) {
		log.Printf("request failed: %v", err)
	}
	fail(w, 500, "Внутренняя ошибка. Повторите попытку")
}
