# syntax=docker/dockerfile:1
ARG FFMPEG_IMAGE="mwader/static-ffmpeg:9.1-1"

FROM ${FFMPEG_IMAGE} AS ffmpeg

FROM node:24-slim AS base
RUN apt update && \
    apt install ca-certificates -qy && \
    mkdir -p /distroless/bin /distroless/etc/ssl/certs && \
    cp /usr/local/bin/node /distroless/bin/node && \
    cp /etc/ssl/certs/ca-certificates.crt /distroless/etc/ssl/certs/ca-certificates.crt

FROM base AS builder
WORKDIR /app
COPY package.json pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
RUN corepack enable && pnpm i
# Fail the build when ffmpeg cannot run on this platform
RUN --mount=type=bind,from=ffmpeg,source=/ffmpeg,target=/tmp/ffmpeg \
    /tmp/ffmpeg -hide_banner -version > /dev/null
COPY . .
RUN npm run build:docker

## Runtime filesystem: busybox, node and the app user. It ships as its own layer.
FROM busybox:latest AS runtime
COPY --from=base /distroless/ /
# Write the user directly: adduser stamps /etc/shadow with the current day.
RUN echo 'nodejs:x:1001:nextjs' >> /etc/group && \
    echo 'nextjs:x:1001:1001::/app:/bin/false' >> /etc/passwd && \
    echo 'nextjs:!::0:99999:7:::' >> /etc/shadow

FROM runtime AS app
COPY --from=builder /app/.next/standalone /app/
COPY --from=builder /app/.next/static /app/.next/static
COPY --from=builder /app/scripts/serverLauncher/startServer.js /app/startServer.js
RUN mkdir -p /app/.cache && chown -R nextjs:nodejs /app

FROM scratch
COPY --from=runtime / /
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=app /app /app
ENV NODE_ENV="production" \
    FFMPEG_PATH="/usr/local/bin/ffmpeg"
USER nextjs
CMD ["node", "/app/startServer.js"]
