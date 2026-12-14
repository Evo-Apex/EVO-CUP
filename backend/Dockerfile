# ---- build ----
FROM golang:1.25-alpine AS build
WORKDIR /src
RUN apk add --no-cache git ca-certificates
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/apexnexus-api ./cmd/api

# ---- runtime ----
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 apex
WORKDIR /app
COPY --from=build /out/apexnexus-api /app/apexnexus-api
USER apex
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/app/apexnexus-api"]

