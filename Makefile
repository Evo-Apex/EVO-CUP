SHELL := /bin/bash

.PHONY: dev-api dev-web build-api build-web test test-api build up down logs

dev-api:
	cd backend && go run ./cmd/api

dev-web:
	cd frontend && npm install && npm run dev

build-api:
	cd backend && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/apexnexus-api ./cmd/api

build-web:
	cd frontend && npm ci && npm run build

build: build-api build-web

test: test-api

test-api:
	cd backend && go test ./...

up:
	docker compose up -d --build

down:
	docker compose down

logs:
	docker compose logs -f api
