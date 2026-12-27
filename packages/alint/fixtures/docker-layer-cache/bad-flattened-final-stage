# syntax=docker/dockerfile:1
ARG FFMPEG_IMAGE="mwader/static-ffmpeg:9.1-1"

FROM ${FFMPEG_IMAGE} AS ffmpeg

FROM node:24-slim AS base
RUN apt update && \
    apt install ca-certificates -qy && \
    mkdir -p /distroless/bin /distroless/lib /distroless/etc/ssl/certs && \
    cp /usr/lib/$(arch)-linux-gnu/libstdc++.so.6 /distroless/lib/libstdc++.so.6 && \
    cp /usr/local/bin/node /distroless/bin/node && \
    cp /etc/ssl/certs/ca-certificates.crt /distroless/etc/ssl/certs/ca-certificates.crt

FROM base AS builder
WORKDIR /app
COPY package.json pnpm-workspace.yaml ./
RUN corepack enable && pnpm i
COPY . .
RUN npm run build:docker

FROM busybox:latest AS app
COPY --from=base /distroless/ /
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=builder /app/.next/standalone /app/
COPY --from=builder /app/.next/static /app/.next/static
RUN chown -R 1001:1001 /app

FROM scratch
# alint-expect
COPY --from=app / /
ENV NODE_ENV="production" PORT="3210"
USER 1001
CMD ["node", "/app/server.js"]
