FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /src
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ .
ARG E2E_COVERAGE=0
RUN E2E_COVERAGE=$E2E_COVERAGE npm run build

FROM --platform=$BUILDPLATFORM golang:1.26.4-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd cmd
COPY migrations migrations
COPY --from=web /src/dist/ cmd/shop/public/
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /shop ./cmd/shop

FROM debian:12-slim
ARG REVISION
LABEL org.opencontainers.image.revision=$REVISION
COPY --from=build /shop /usr/local/bin/shop
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/shop"]
