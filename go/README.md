# LobeHub Go services

One Go module for the services of LobeHub that are written in Go. LobeHub works without them: the main server only calls a service whose address it has been given, and its Docker image contains none of them.

| Service                      | What it does                                                                         | The main server uses it with                 | More                                      |
| ---------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------- |
| `cmd/oidc`                   | Signs people and OAuth apps in, and signs the internal tokens                        | `OIDC_SERVICE_URL`, `OIDC_SERVICE_TOKEN`     | [Below](#oidc-service)                    |
| `cmd/agent-runtime-worker`   | Runs agents: the engine in Go, next to the one in TypeScript                         | `AGENT_RUNTIME_WORKER_URL` and what it needs | [README](internal/agentruntime/README.md) |
| `cmd/agent-runtime-gateway`  | Carries the events of a run to clients, and calls to devices                         | The same                                     | [README](internal/agentgateway/README.md) |
| `cmd/agent-runtime-watchdog` | Finds turns that no worker continues, and puts them back into the queue or ends them | Nothing calls it                             | [README](internal/agentruntime/README.md) |
| `cmd/api`                    | Answers some of what the app asks, next to tRPC                                      | `GO_API_URL`                                 | [Below](#api-service)                     |

The [Dockerfile](Dockerfile) builds one image with the worker, the gateway and the watchdog. The OIDC service and the API service have none here; build them with `go build ./cmd/oidc ./cmd/api`. `cmd/render-request` and `cmd/replay-turn` are no services: they [compare the two engines](internal/parity/README.md).

Both engines have to behave the same. Before changing one, read the [`go-agent-engine`](../.agents/skills/go-agent-engine/SKILL.md) skill. The same goes for the API service and the tRPC procedures it has too: read [`go-api`](../.agents/skills/go-api/SKILL.md).

## Packages

| Path                                                                                                                       | Content                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Shared**                                                                                                                 |                                                                                                                          |
| `pkg/shutdown`                                                                                                             | [How a service stops](#how-a-service-stops)                                                                              |
| `pkg/caller`                                                                                                               | Which internal service sent a request, by its token or certificate                                                       |
| `pkg/mtls`                                                                                                                 | The [certificates](#certificates-instead-of-tokens) by which internal services know each other                           |
| `pkg/access`                                                                                                               | Which internal service may call which method                                                                             |
| `pkg/verify`                                                                                                               | For services that check a token of the OIDC service: a copy of its public keys                                           |
| **OIDC service**                                                                                                           |                                                                                                                          |
| `pkg/oidc/server`                                                                                                          | Configuration, start and stop, health checks, the internal port                                                          |
| `pkg/oidc/business`                                                                                                        | [Business Slots](#business-slots): what a deployment may replace                                                         |
| `pkg/oidc/provider`                                                                                                        | The OAuth and OpenID Connect endpoints                                                                                   |
| `pkg/oidc/tokens`                                                                                                          | The kinds of internal tokens, and who may ask for them                                                                   |
| `pkg/oidc/store`                                                                                                           | Queries, the generated code for them, and `grants.sql`                                                                   |
| `pkg/oidc/clients`, `pkg/oidc/keys`                                                                                        | Client metadata; signing keys, cookie signatures and stored secrets                                                      |
| `pkg/oidc/connector`                                                                                                       | LobeHub's own metadata as a client of other services                                                                     |
| `pkg/oidc/internal`                                                                                                        | The OAuth apps that users create, the internal API, the calls back to the main server, metrics                           |
| **API service**                                                                                                            |                                                                                                                          |
| `pkg/api/server`                                                                                                           | Configuration, start and stop, where the methods are, health checks, metrics                                             |
| `pkg/api/identity`                                                                                                         | Who sent a request: the token, the account, the workspace                                                                |
| `pkg/api/devicekey`                                                                                                        | `DeviceKeyService`: the public keys of devices, for advanced security. Not in tRPC                                       |
| `pkg/api/passkey`                                                                                                          | `PasskeyService`: which passkeys a user has, for the apps. Not in tRPC                                                   |
| `pkg/api/stats`                                                                                                            | `StatsService`: the numbers of the Stats page                                                                            |
| `pkg/api/store`                                                                                                            | Queries, the generated code for them, and `grants.sql`                                                                   |
| **Agent Runtime**                                                                                                          |                                                                                                                          |
| `internal/agentruntime`                                                                                                    | The worker and the watchdog: the engine, its state in Redis and its rows in PostgreSQL                                   |
| `internal/agentgateway`, `internal/devicegateway`                                                                          | The gateway: events for clients; where devices are connected, and their calls                                            |
| `internal/bridge`                                                                                                          | The connection to the gateways of LobeHub on Cloudflare                                                                  |
| `internal/redisdb`, `internal/agenda`, `internal/settings`, `internal/redact`, `internal/observe`                          | What these services share: Redis and its keys, lists of due work, settings, what a visitor may not see, logs and metrics |
| `pkg/agentruntime`, `pkg/contextengine`, `pkg/conversationflow`, `pkg/modelruntime`, `pkg/modelbank`, `pkg/tokenestimator` | Ports of the packages in `packages/` with these names                                                                    |
| `pkg/sharp`, `pkg/js`                                                                                                      | What sharp makes of an image, and the parts of JavaScript that decide the bytes of a request                             |
| **Tests and tools**                                                                                                        |                                                                                                                          |
| `pkg/testdb`                                                                                                               | A database for each test, built from the real migrations                                                                 |
| `internal/testutil`                                                                                                        | What several tests need                                                                                                  |
| `internal/parity`, `scripts`                                                                                               | The comparison with the engine in TypeScript, and the data exported from it                                              |
| **Generated, do not edit**                                                                                                 |                                                                                                                          |
| `gen`, `schema.sql`, `pkg/testdb/triggers.sql`, `*/store/db`                                                               | See [below](#generated-code)                                                                                             |

Code that another module needs is in `pkg`. Nothing there may import `internal`, which only this module can use. CI checks it.

## Generated code

```bash
bun run go:generate
```

- **Protobuf:** the definitions are in [`proto/`](../proto). `buf` writes Go code to `gen` and TypeScript code to [`packages/proto`](../packages/proto).
- **Database:** the tables are defined only in Drizzle. `schema.sql` is an export of all of them, and sqlc checks the queries against it. `bun run db:generate` updates the export too. Go never migrates the database.

`schema.sql` is for sqlc and cannot create a database. Which tables a service may touch is decided by its `grants.sql`; the one of the agent engine opens the rows of all tables, and without it runs can stop, see [who judges the sources](internal/agentruntime/README.md#who-judges-the-sources). That includes what the triggers of the search sync write, as they act with the rights of whoever changes a row. A script installs them instead of a migration, so `triggers.sql` is an export of them, and every test database has them. Defaults that Drizzle fills in from code, such as a new `updated_at` on every update, are not part of the SQL, so a query has to set them itself.

## OIDC service

### Configuration

| Variable                                   | Meaning                                                                                                                                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OIDC_SERVICE_TOKENS`                      | Required. `name=token` pairs separated by commas, one token per caller, at least 32 characters. A name has lowercase letters, digits and hyphens. To rotate a token, list the caller twice                      |
| `OIDC_DATABASE_URL`, else `DATABASE_URL`   | LobeHub's database. Use an account with the rights in [`grants.sql`](pkg/oidc/store/grants.sql)                                                                                                                 |
| `OIDC_HOST_URL`, `OIDC_HOST_TOKEN`         | Required. The address of the main server's port for internal calls, and the credential for it, which is the one named `oidc` in `INTERNAL_RPC_TOKENS` there                                                     |
| `APP_URL`, `JWKS_KEY`, `KEY_VAULTS_SECRET` | Required. The same values as in the main server, as with every other variable it reads for OIDC: `KEY_VAULTS_FALLBACK_SECRET`, `MARKET_BASE_URL`, `OIDC_ENABLE_*`, `OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL` |
| `OIDC_PUBLIC_ADDR`, `OIDC_PUBLIC_URL`      | The port and the address of the service's own domain. Leave both out when it has none                                                                                                                           |
| `OIDC_INTERNAL_ADDR`                       | Where the internal port listens, `127.0.0.1:3311` by default. Do not expose it                                                                                                                                  |
| `OIDC_METRICS_ADDR`                        | Where Prometheus reads `/metrics`, such as `:9090`, and the platform `/healthz` and `/readyz`. It asks for no credential, so do not expose it. Off when empty                                                   |
| `KEEP_ALIVE_TIMEOUT`                       | How long an idle connection stays open, in milliseconds, 120000 by default. Behind a load balancer it has to be longer than the idle timeout there. The main service reads the same variable                    |

The main server uses the service when `OIDC_SERVICE_URL` and `OIDC_SERVICE_TOKEN` are set. The token is the one named `lobehub` in `OIDC_SERVICE_TOKENS`. The [gateway](internal/agentgateway/README.md) of the agent engine is another caller, `agent-runtime-gateway`. Both implementations use the same tables, so a deployment can switch in either direction without signing anyone out.

With a domain of its own, also give the main server `OIDC_PUBLIC_URL`, the same as here. It tells LobeHub's desktop app and CLI in the global config (`oidcPublicUrl`), which then sign in and renew at that address without the detour through `/oidc` of the main server. That one keeps working for older versions and for everybody else.

OAuth apps that users create from then on have this address as their issuer, and are refused below `/oidc` of the main server. Apps from before work at both, until their owner says on the settings page that the app has moved. `oidc_clients.issuer_migrated_at` tells which is which.

The other way, services call the main server with ConnectRPC on a port of its own. Set `INTERNAL_RPC_PORT` there, such as `3313`, and `INTERNAL_RPC_TOKENS`, which names the callers in the form of `OIDC_SERVICE_TOKENS`. Without the port the main server does not answer them at all: this service cannot work, and [Agent Runtime](internal/agentruntime/README.md) is not offered. Do not expose the port. What it serves is listed in [`internal-rpc`](../apps/server/src/router-hono/internal-rpc/index.ts), and to whom in the [table](../apps/server/src/router-hono/internal-rpc/accessTable.ts) beside it.

This service also signs all internal tokens, once the main server has `OIDC_SERVICE_URL`. Without it the main server signs them itself, with the same keys and claims, so either can take over at any time. The types are in [`pkg/oidc/tokens/types.go`](pkg/oidc/tokens/types.go). The service has to know a type before the main server asks for it: deploy a new one here first. No token is valid for more than a day, whatever `INTERNAL_JWT_EXPIRATION` says.

The main server gets the public keys from here too, instead of reading `JWKS_KEY`, and keeps them in memory: it goes on checking tokens when this service does not answer. A main server that has just started has no keys yet. On Kubernetes its `/readyz` returns 503 until it has fetched them, so start this service first, and expect new Pods to wait while it does not answer. The main server asks again every ten minutes, and when a token names a key it does not know. Keep `JWKS_KEY` there while you may want to go back to the provider in Node.

To change a key, first add the new one behind the old one in `JWKS_KEY`, everywhere, and let it run for a quarter of an hour, so that whoever checks tokens has it. Without the wait, valid tokens are refused and people are signed out. Then put it first: the first key signs, the others only verify. Remove the old one when its last token has expired. If it has leaked, remove it at once and restart the main server too, which otherwise accepts it until it has fetched the keys again.

`GET /healthz` answers while the process runs, `GET /readyz` when the database answers too and the keys are there. They are on the internal port, and on that of `OIDC_METRICS_ADDR`, which is the better one for probes: it stays open until the process ends.

Prometheus finds under `/metrics` how long requests took and how they ended (`lobehub_oidc_http_request_duration_seconds`, by port, route and status code), what was issued (`lobehub_oidc_tokens_total`), and whether requests wait for a database connection (`lobehub_oidc_db_*`), besides the usual numbers of the Go runtime and the process.

### Business Slots

`cmd/oidc` only passes `business.Default()` to `server.Run`. Another module replaces a slot by calling it with its own values:

```go
func main() {
	slots := business.Default()
	slots.Rules = rules
	server.Run(slots)
}
```

## API service

Answers some of the tRPC procedures of the main server with [ConnectRPC](https://connectrpc.com). The definitions are in [`proto/lobehub/api`](../proto/lobehub/api/v1). The app asks it once the main server has `GO_API_URL` and the user has chosen it in Labs. `DeviceKeyService` and `PasskeyService` are only here, so the app asks them without that choice.

Each method has two addresses on the same port:

- `/rpc/<service>/<method>` for clients. Connect and gRPC-Web work with any proxy for HTTP.
- `/<service>/<method>` for other services, which can use gRPC too, without TLS (h2c). gRPC has no place for a prefix in its addresses.

| Variable                                 | Meaning                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_ADDR`                               | Where it listens, `127.0.0.1:3314` by default                                                                                                     |
| `API_DATABASE_URL`, else `DATABASE_URL`  | LobeHub's database. Use an account with the rights in [`grants.sql`](pkg/api/store/grants.sql)                                                    |
| `CONFIG_REDIS_URL`                       | The same value as in the main server. `DeviceKeyService` keeps its data there, below `device-keys:`, and is not offered without it                |
| `OIDC_SERVICE_URL`, `OIDC_SERVICE_TOKEN` | Required. The address of the OIDC service's internal port, and the credential for it, which is the one named `api` in `OIDC_SERVICE_TOKENS` there |
| `APP_URL`, `AUTH_SECRET`                 | Required. The same values as in the main server, to read the cookie of a session. Also `AUTH_COOKIE_PREFIX`, if the main server has it            |
| `API_METRICS_ADDR`                       | Where Prometheus reads `/metrics`. It asks for no credential, so do not expose it. Off when empty                                                 |
| `KEEP_ALIVE_TIMEOUT`                     | As for the OIDC service                                                                                                                           |

On the main server, set `GO_API_URL`, such as `http://api:3314`. It then passes on every request below `/rpc`. A gateway in front of both can send `/rpc` here directly; it must not remove the prefix. Keep `GO_API_URL` even then, because it also makes Labs offer the service.

The service checks by itself who sent a request, and takes what tRPC takes from LobeHub's apps: the access token of a login, and in a browser the cookie of the website's session. It checks tokens with the public keys of the OIDC service, and the cookie with `AUTH_SECRET`, as Better Auth does. The session, the account and the workspace are looked up in the database on every request. API keys are not accepted.

It keeps the keys in memory, so it goes on answering while the OIDC service is down. A process that never got them answers a token with `unavailable`, which signs nobody out. The main server and the OIDC service need the same `JWKS_KEY`, unless the main server has `OIDC_SERVICE_URL` and lets that one sign.

`GET /healthz` answers while the process runs, `GET /readyz` when the database answers too. Redis is not asked, because only `DeviceKeyService` needs it. They are on the port of `API_ADDR`, outside of `/rpc`, so clients do not reach them through a gateway, and on that of `API_METRICS_ADDR`, which stays open until the process ends.

## How a service stops

All programs here stop in the same way, with [`pkg/shutdown`](pkg/shutdown/shutdown.go). SIGTERM and an interrupt mean the same.

1. `/readyz` returns 503 at once, and `/healthz` still 200. Each answer has `Connection: close`, so that the client opens its next connection to another replica. A client with HTTP/2 gets a GOAWAY; the services among themselves only use HTTP/1.1.
2. For 15 seconds the process takes new connections and requests as before. Those that send them do not know yet that it stops: a load balancer that probes it every five seconds and gives up after three failures needs that long. A platform does not have to wait before it sends the signal, for example with a `preStop` hook.
3. Then it closes its ports, finishes what has begun, and ends with 0. When its time is over it logs an error and ends with 1, whatever is left.

| Service  | New connections | Then finishes                                       | Ends after | The platform waits at least |
| -------- | --------------- | --------------------------------------------------- | ---------- | --------------------------- |
| OIDC     | 15 s            | requests, 35 s                                      | 55 s       | 60 s                        |
| API      | 15 s            | requests, 65 s                                      | 85 s       | 90 s                        |
| Gateway  | 15 s            | streams and device calls, 25 s, then requests, 10 s | 55 s       | 60 s                        |
| Worker   | 15 s            | its turns; it takes none after the signal           | 59 min     | 1 h                         |
| Watchdog | none come       | the checks that have begun                          | 25 s       | 30 s                        |

Set `terminationGracePeriodSeconds` or `stop_grace_period` to the last column, plus the time of a `preStop` hook. With less the process is killed in the middle; a turn then goes on elsewhere, but only after its lease has run out.

A second SIGTERM changes nothing. A second interrupt, such as Ctrl-C, ends the process at once when it comes more than a second after the first.

The main server does the same when it runs in production. On Kubernetes, with `DEPLOY_PLATFORM`, it has `/readyz` on its management port, `SHUTDOWN_DRAIN_DELAY_MS` for the 15 seconds and `SHUTDOWN_TIMEOUT_MS` for all of it. Anywhere else it has no `/readyz`, and all of it takes `HONO_SHUTDOWN_TIMEOUT_MS`: 10 seconds, or an hour with Agent Runtime. At most half of that is for new connections, so allow 30 seconds or more behind a load balancer that learns of the stop by itself.

A client keeps an idle connection to these services for only 4 seconds. A server closes idle connections when its 15 seconds are over, and a request that was just being sent on one would be lost.

## Certificates instead of tokens

Internal services can prove who they are with certificates. The main server, the worker of the agent engine and its gateway take them; the OIDC service and the API service still use tokens. See [their settings](internal/agentruntime/README.md#certificates).

| Variable            | Meaning                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `INTERNAL_TLS_DIR`  | The folder with `tls.crt`, `tls.key` and `ca.crt`. Without it nothing changes. A process does not start when it is set and cannot be used |
| `INTERNAL_TLS_PORT` | The port for callers with a certificate, 8443 by default. It is for several services on one computer; leave it out in a deployment        |

- **Name:** a certificate has exactly one URI, `spiffe://<environment>.lobehub.internal/<service>`, and the DNS name at which others call the service. Both sides have to be of the same environment, and signed by a root in the `ca.crt` of the other.
- **Which one is used:** the address decides. With `https://` a client that has a certificate shows it and sends no token, with `http://` it sends the token. It never tries the other one. On the port for certificates a token means nothing.
- **Both at a time:** a service opens its port for tokens when it has tokens, also next to the port for certificates. With a certificate and no tokens it stays closed. For the main server that is `INTERNAL_RPC_PORT` with `INTERNAL_RPC_TOKENS`.
- **Renewal:** the files are read again every minute. New connections use new files, and open ones stay as they are. When new files cannot be used, the process logs an error and goes on with what it has. To replace a root, first trust both everywhere, then renew all certificates, then remove the old root.

**Who may call what** is a table in the code of each service, one line for each method, or for an HTTP method with a path, such as `POST /internal/llm/{protocol}`. One without callers has an empty list, and a request for anything else is refused. A service does not start when a method has no line or a line has no method. `lobehub.internal.v1.AccessService/GetAccessTable` answers with the table of the running process, to every service that proves who it is. It is the only method that may be open like this. A certificate names a service, not a user: a method that is told a user acts for that one.

Metrics: `lobehub_internal_tls_not_after_seconds` (when the certificate in use expires), `lobehub_internal_tls_reload_failures_total`, and `lobehub_internal_requests_total` by `transport`, `caller`, `method` and `outcome`. A connection without a valid certificate ends before there is a request, so it is only in the log.

## Tests

They need disposable databases: a PostgreSQL with pgvector and, for Agent Runtime and its gateway, a Redis 7.

```bash
docker run --rm -d -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test pgvector/pgvector:pg17
docker run --rm -d -p 127.0.0.1:56379:6379 redis:7-alpine redis-server --save "" --appendonly yes --appendfsync always --maxmemory-policy noeviction
export GO_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres
export GO_TEST_REDIS_URL=redis://127.0.0.1:56379
export GOFLAGS=-tags=nodynamic
cd go && gofmt -l . && go vet ./... && go test -race -count=1 -p 2 -timeout 30m ./...
```

- `-count=1` matters: Go caches results without noticing a changed migration.
- `-p 2` tests two packages at a time. More slow each other down until tests with a time limit fail.
- `nodynamic` is how the image is built. Without it, a build of the worker without cgo fails on Linux.
- The databases are left behind when a run is killed, so use a container that can be thrown away.

For the OIDC service and the shared packages, `./pkg/oidc/... ./pkg/access ./pkg/caller ./pkg/mtls ./pkg/shutdown ./pkg/verify` take about a minute and need no Redis. Tests that miss a database are skipped, except in CI, which also runs those of Agent Runtime against a Valkey cluster.

The other two run in the root of the repository. This one sends the same requests to the provider in Node and to the OIDC service, and expects the same answers, cookies and rows:

```bash
export OIDC_PARITY_DATABASE_URL=$GO_TEST_DATABASE_URL
bunx vitest run --project server apps/server/src/services/oidc/__tests__/parity
```

A service in Go and one in Node call each other with certificates, and get new ones on the way:

```bash
go -C go build -o /tmp/peer ./pkg/mtls/mtlstest/peer
INTERNAL_TLS_PEER=/tmp/peer pnpm --filter @lobechat/proto test
```
