#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

container=$(docker run -d --rm -e POSTGRES_DB=shop -e POSTGRES_PASSWORD=api-test-password \
  -p 127.0.0.1::5432 postgres:17)
trap 'docker stop "$container" >/dev/null 2>&1 || true' EXIT

for i in {1..30}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d shop >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d shop
address=$(docker port "$container" 5432/tcp)
TEST_DATABASE_URL="postgres://postgres:api-test-password@$address/shop?sslmode=disable" go test -race -v "$@" ./...
