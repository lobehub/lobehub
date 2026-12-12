FROM node:24-slim AS builder
WORKDIR /app
RUN corepack enable
COPY . .
# alint-expect
RUN pnpm install --frozen-lockfile
RUN pnpm run build

FROM node:24-slim
WORKDIR /app
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
CMD ["node", "dist/index.js"]
