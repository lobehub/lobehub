# syntax=docker/dockerfile:1
ARG BUILD_IMAGE=node:24-trixie
ARG RUNTIME_IMAGE=node:24-trixie-slim
ARG FFMPEG_IMAGE=mwader/static-ffmpeg:9.1-1

FROM ${FFMPEG_IMAGE} AS ffmpeg

FROM ${BUILD_IMAGE} AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build && pnpm run build:migrate

FROM ${RUNTIME_IMAGE}
# The static ffmpeg comes before the app layers so a code change does not re-upload it.
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
RUN ffmpeg -hide_banner -version > /dev/null
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build --chown=node:node /app/.next/standalone/ ./
COPY --from=build --chown=node:node /app/.next/static/ ./.next/static/
COPY --from=build /app/dist/db-migrate/ ./db-migrate/
COPY docker/db-migrate.sh ./db-migrate/migrate.sh
# Build identity, read at run time.
ARG APP_GIT_SHA
ARG DEPLOYMENT_ID
LABEL com.example.deployment-id="${DEPLOYMENT_ID}"
ENV APP_GIT_SHA="${APP_GIT_SHA}" \
    DEPLOYMENT_ID="${DEPLOYMENT_ID}"
USER node
EXPOSE 3000
CMD ["node", "server.js"]
