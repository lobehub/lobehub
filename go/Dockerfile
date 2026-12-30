# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY . .
ARG TARGETOS
ARG TARGETARCH
# The version in the package.json of the same commit, which is outside this
# context. Providers see it, as they see that of LobeHub Server.
ARG LOBEHUB_VERSION
RUN test -n "$LOBEHUB_VERSION" || { echo "Build with --build-arg LOBEHUB_VERSION=<version of package.json>" >&2; exit 1; }
RUN CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" go build -tags nodynamic -trimpath \
  -ldflags "-X github.com/lobehub/lobehub/go/internal/settings.version=$LOBEHUB_VERSION" \
  -o /out/ ./cmd/agent-runtime-worker ./cmd/agent-runtime-gateway ./cmd/agent-runtime-watchdog

# One image for the three services. The command names the one to start:
# /worker, /gateway or /watchdog. There is no default, so that a forgotten
# command fails instead of starting another service.
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
# The worker and the watchdog contain image libraries and translations of some.
COPY pkg/sharp/NOTICE pkg/sharp/licenses /licenses/
COPY --from=build /out/agent-runtime-worker /worker
COPY --from=build /out/agent-runtime-gateway /gateway
COPY --from=build /out/agent-runtime-watchdog /watchdog
USER 65532:65532
# The gateway has a port of its own for clients, AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR.
# Each service has one for metrics and health checks, 9090. Services that know each
# other by certificates use 8443 instead of 8080, and of 8081 for internal calls.
EXPOSE 8080 8081 8443 9090
