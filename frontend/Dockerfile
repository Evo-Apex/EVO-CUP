# ---- brotli 动态模块源码（波 P38）----
# ngx_brotli 带 brotli 子模块，一次 clone 两个 stage 共用。
FROM nginx:1.27.5-alpine AS brotli-src
# ngx_brotli 仓库只有 v1.0.0rc 一个远古 tag，维护线在 master——按 commit SHA
# 钉死（GitHub 支持 fetch 任意 SHA）。升版时换 SHA + 注释日期。
ARG NGX_BROTLI_SHA=53e0fb55f250f48fe80c0ddbf6c0f7103cdbaae1
RUN apk add --no-cache git \
    && git clone https://github.com/google/ngx_brotli.git /ngx_brotli \
    && cd /ngx_brotli \
    && git fetch --depth 1 origin ${NGX_BROTLI_SHA} \
    && git checkout FETCH_HEAD \
    && git submodule update --init --depth 1

# ---- brotli 动态模块编译 ----
# 动态模块必须与运行镜像**完全同版本**的 nginx 源码编译（--with-compat 只保
# 相邻小版本）。所以运行镜像钉死 1.27.5-alpine——升 nginx 时这里和下面 serve
# stage 的 tag 一起动，只改一处会 ABI 校验失败起不来。
FROM nginx:1.27.5-alpine AS brotli-build
COPY --from=brotli-src /ngx_brotli /ngx_brotli
ARG NGINX_VERSION=1.27.5
RUN apk add --no-cache --virtual .build wget cmake g++ gcc make musl-dev pcre-dev zlib-dev openssl-dev libxslt-dev linux-headers \
    # brotli 子模块的 C 库要自己先编——ngx_brotli 的 config 只负责链接
    # deps/brotli/out 里的 libbrotli{enc,common}.a，不代编（漏了这步
    # 就是 "cannot find -lbrotlienc"）。不带 --target：子模块 pin 的 brotli
    # 版本没有 encaps 元 target，全量编最稳。
    && cd /ngx_brotli/deps/brotli && mkdir -p out && cd out \
    && cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF .. \
    && cmake --build . --config Release \
    && cd /tmp \
    && wget -qO- https://nginx.org/download/nginx-${NGINX_VERSION}.tar.gz | tar xz -C /tmp \
    && cd /tmp/nginx-${NGINX_VERSION} \
    && ./configure --with-compat --add-dynamic-module=/ngx_brotli \
    && make modules \
    && mkdir -p /ngx_modules && cp objs/ngx_http_brotli_*.so /ngx_modules/ \
    && apk del .build \
    && rm -rf /tmp/nginx-${NGINX_VERSION}

# ---- build ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# 构建期额外产出 .br 预压缩（vite precompress 插件识别 BROTLI=1）。
ENV BROTLI=1
RUN npm run build

# ---- serve ----
FROM nginx:1.27.5-alpine
COPY --from=brotli-build /ngx_modules/ /etc/nginx/modules/
# load_module 只能在主上下文（/etc/nginx/nginx.conf 顶部），conf.d 里不算。
RUN sed -i '1i load_module modules/ngx_http_brotli_filter_module.so;\nload_module modules/ngx_http_brotli_static_module.so;' /etc/nginx/nginx.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
