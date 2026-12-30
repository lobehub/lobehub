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
RUN pnpm run build

FROM ${RUNTIME_IMAGE}
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build --chown=node:node /app/.next/standalone/ ./
COPY --from=build --chown=node:node /app/.next/static/ ./.next/static/
# Video generation runs the system ffmpeg from PATH.
# alint-expect
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
RUN ffmpeg -hide_banner -version > /dev/null
USER node
EXPOSE 3000
CMD ["node", "server.js"]
