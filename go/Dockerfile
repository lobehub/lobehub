# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY . .
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" go build -tags nodynamic -trimpath -o /out/ ./cmd/loop-worker ./cmd/gateway ./cmd/loop-watchdog

FROM scratch AS runtime
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
USER 65532:65532

FROM runtime AS gateway
COPY --from=build /out/gateway /gateway
# For LobeHub's own services. Clients get a port of their own, LOOP_GATEWAY_PUBLIC_ADDR.
EXPOSE 8081
ENTRYPOINT ["/gateway"]

FROM runtime AS watchdog
# Like the worker it contains image libraries and translations of some.
COPY loop/picture/NOTICE loop/picture/licenses /licenses/
COPY --from=build /out/loop-watchdog /watchdog
EXPOSE 8082
ENTRYPOINT ["/watchdog"]

FROM runtime AS worker
COPY loop/picture/NOTICE loop/picture/licenses /licenses/
COPY --from=build /out/loop-worker /worker
EXPOSE 8080
ENTRYPOINT ["/worker"]
