#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

run_id="dela-e2e-$(date +%s)-$$"
port=${E2E_PORT:-18080}
origin="http://localhost:$port"
dsn=postgres://postgres:e2e-db-password@db/shop?sslmode=disable

cleanup() {
  docker rm -fv "$run_id-app" "$run_id-db" >/dev/null 2>&1 || true
  docker network rm "$run_id" >/dev/null 2>&1 || true
  docker image rm "$run_id" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker build --build-arg "E2E_COVERAGE=${E2E_COVERAGE:-0}" -t "$run_id" .
docker network create "$run_id" >/dev/null
docker run -d --name "$run_id-db" --network "$run_id" --network-alias db \
  -e POSTGRES_DB=shop -e POSTGRES_PASSWORD=e2e-db-password postgres:17 >/dev/null

for i in {1..30}; do
  if docker exec "$run_id-db" pg_isready -h 127.0.0.1 -U postgres -d shop >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$run_id-db" pg_isready -h 127.0.0.1 -U postgres -d shop
docker run --rm --network "$run_id" -e DATABASE_URL="$dsn" "$run_id" migrate
printf '%s' e2e-owner-password | docker run --rm -i --network "$run_id" \
  -e DATABASE_URL="$dsn" "$run_id" reset-superadmin owner@example.test
docker run -d --name "$run_id-app" --network "$run_id" -p "127.0.0.1:$port:8080" \
  -e DATABASE_URL="$dsn" -e PUBLIC_ORIGIN="$origin" "$run_id" >/dev/null

for i in {1..30}; do
  if curl -fsS "$origin/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$origin/healthz" >/dev/null
E2E_URL="$origin" npm --prefix web run test:e2e -- "$@"
