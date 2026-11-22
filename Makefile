.PHONY: check test-api test-e2e test-report deploy-server deploy-dev

check:
	go test ./...
	npm --prefix web ci --no-audit --no-fund
	npm --prefix web run build

test-api:
	./script/test-api.sh

test-e2e:
	./script/test-e2e.sh

test-report:
	./script/test-report.sh

deploy-server:
	./infra/deploy-server

deploy-dev:
	./infra/deploy-dev

.PHONY: deploy-prod
deploy-prod:
	@test -n "$(DIGEST)" || (echo 'Укажите DIGEST=sha256:… проверенного dev-релиза' >&2; exit 2)
	./infra/deploy-prod "$(DIGEST)"

.PHONY: lint deploy-prod-ci
lint:
	@test -z "$$(gofmt -l cmd migrations)" || (gofmt -l cmd migrations; exit 1)
	go vet ./...
	npm --prefix web run lint

deploy-prod-ci:
	./infra/publish-release prod
