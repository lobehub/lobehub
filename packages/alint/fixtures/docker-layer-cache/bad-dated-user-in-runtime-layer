# syntax=docker/dockerfile:1
FROM node:24-slim AS base
RUN mkdir -p /distroless/bin && cp /usr/local/bin/node /distroless/bin/node

FROM base AS builder
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

## Runtime filesystem, shipped as its own layer before the app.
FROM busybox:latest AS runtime
COPY --from=base /distroless/ /
# alint-expect
RUN addgroup -S -g 1001 nodejs && \
    adduser -D -G nodejs -H -S -h /app -u 1001 nextjs

FROM runtime AS app
COPY --from=builder /app/.next/standalone /app/
RUN chown -R nextjs:nodejs /app

FROM scratch
COPY --from=runtime / /
COPY --from=app /app /app
USER nextjs
CMD ["node", "/app/server.js"]
