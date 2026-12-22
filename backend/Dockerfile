# ---- build ----
# 版本注入（契约 §1.2）：release.yml 传 build-arg，本地无参构建落 dev/unknown 缺省。
# 教训（v34.0.0 铺设日实锤）：workflow 传了 build-arg 而这里没声明 ARG 时，
# docker 只警告不报错、build-arg 整个蒸发——镜像里永远是 dev，Updater 的
# version_checking 从此每次更新必误判。ARG 声明漏一格 = 全链路版本失明。
ARG APP_VERSION=dev
ARG GIT_SHA=unknown

FROM golang:1.25-alpine AS build
# 多阶段 ARG 作用域（v34.0.5 铺设日实锤）：全局 ARG 只对 FROM 行可见，
# 进了阶段就是空串——build-arg 喂得再满也蒸发在阶段边界上。每个用它的阶段
# 必须各自 re-declare（无值 re-declare = 继承全局 ARG 的值）。
ARG APP_VERSION
ARG GIT_SHA
WORKDIR /src
RUN apk add --no-cache git ca-certificates
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
# -X 目标变量名与 cmd/api/main.go 的 appVersion/gitSHA 一字不差（大小写敏感）
RUN CGO_ENABLED=0 go build -trimpath \
      -ldflags="-s -w -X main.appVersion=${APP_VERSION} -X main.gitSHA=${GIT_SHA}" \
      -o /out/apexnexus-api ./cmd/api

# ---- runtime ----
FROM alpine:3.20
ARG APP_VERSION
ARG GIT_SHA
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 apex
WORKDIR /app
COPY --from=build /out/apexnexus-api /app/apexnexus-api
USER apex
# 双保险：ldflags 已烘进二进制，ENV 再留一份给「不重编只换 env」的排查场景
ENV PORT=8080 APP_VERSION=${APP_VERSION} GIT_SHA=${GIT_SHA}
EXPOSE 8080
ENTRYPOINT ["/app/apexnexus-api"]

