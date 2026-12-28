# Agent Loop

The worker runs the agent loop of LobeHub: it asks the models, writes the
conversations to LobeHub's PostgreSQL and keeps running turns in a Redis of
its own. LobeHub Server assembles a turn and executes its tools. The Agent
Gateway and Device Hub carry events to clients and calls to devices, and the
watchdog looks after turns that nobody works on. None of them needs
Cloudflare. Run compatible versions of LobeHub Server and these services.

## Run locally

Use Go 1.26 or the targets in the [Dockerfile](../Dockerfile). Commands run in
`go/`. The protocol between LobeHub Server and the worker is in
[`proto/lobehub/loop`](../../proto/lobehub/loop).
Existing conversations continue using the original gateway. Expose only the
browser route through the public ingress, over WSS. Protect internal RPCs and
the publisher with a private network and TLS outside a local machine.

Generate four independent random secrets of at least 32 bytes. Configure
each process with only its own secrets. Never expose them in client config.

| Variable                                   | Used by                                  | Meaning                                                                                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LOOP_SERVICE_TOKEN`                       | Host, worker                             | What the host shows the worker, and the worker shows the model gateway of a deployment that pays for models                                                                                                                                                                    |
| `LOOP_HOST_RPC_URL`, `LOOP_HOST_RPC_TOKEN` | Worker                                   | The host's port for internal calls, e.g. `http://127.0.0.1:3313`, and the credential for it. The host has them as `INTERNAL_RPC_PORT`, and as `loop` in `INTERNAL_RPC_TOKENS`. Without both it does not offer the engine. See [the other services](../README.md#configuration) |
| `LOOP_GATEWAY_SERVICE_TOKEN`               | Worker, gateway                          | Publish to this gateway only                                                                                                                                                                                                                                                   |
| `LOOP_GATEWAY_JWT_SECRET`                  | Host, gateway                            | Short-lived browser tickets                                                                                                                                                                                                                                                    |
| `LOOP_HOST_URL`                            | Worker, local device gateway             | The host's application port, e.g. `http://127.0.0.1:3010`: the model gateway, and the receipts of devices                                                                                                                                                                      |
| `LOOP_GATEWAY_INTERNAL_URL`                | Worker                                   | Private gateway HTTP(S) base, e.g. `http://127.0.0.1:8081`                                                                                                                                                                                                                     |
| `LOOP_WORKER_ADDR`                         | Worker                                   | Listen address, defaults to `:8080`                                                                                                                                                                                                                                            |
| `LOOP_CONCURRENCY`                         | Worker                                   | Concurrent turns, defaults to 8                                                                                                                                                                                                                                                |
| `LOOP_METRICS_ADDR`                        | Worker, watchdog, gateway                | Optional address, e.g. `:9090`, that serves `GET /metrics` without a credential. Keep it private. See [Metrics and logs](#metrics-and-logs)                                                                                                                                    |
| `AGENT_LOOP_LOG_SAMPLE_RATE`               | Host, worker                             | Share of the runs, 0 to 1, whose lines `agent.step` and `agent.run` are logged. Defaults to 1. Both engines pick the same runs                                                                                                                                                 |
| `LOOP_WORKER_METRICS_TOKEN`                | Worker, monitoring                       | Optional dedicated read-only credential for private metrics                                                                                                                                                                                                                    |
| `LOOP_DATABASE_URL`, else `DATABASE_URL`   | Worker, watchdog                         | LobeHub's database. Use an account of its own with the rights in [grants.sql](store/grants.sql)                                                                                                                                                                                |
| `LOOP_RELEASE`                             | Worker, watchdog, gateway                | Equal for all replicas of one rollout. Turns that a replica leaves behind avoid its release for a while                                                                                                                                                                        |
| `LOOP_LOBEHUB_VERSION`                     | Worker, watchdog, gateway                | Version of LobeHub Server, which some providers are told and the logs name                                                                                                                                                                                                     |
| `LOOP_HOSTED`                              | Worker                                   | `1` for a deployment that serves strangers                                                                                                                                                                                                                                     |
| `LOOP_TRACE_S3_*`                          | Worker                                   | Private bucket for the recordings of running turns: `ENDPOINT`, `REGION`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY` and optionally `ENABLE_PATH_STYLE`. Recordings expire, so the bucket must hold nothing else                                                           |
| `LOOP_TRACE_R2_*`                          | Worker                                   | The same settings for the bucket where LobeHub has always kept its traces. Finished ones are written there and never removed                                                                                                                                                   |
| `LOOP_WATCHDOG_ADDR`                       | Watchdog                                 | Listen address, defaults to `:8082`                                                                                                                                                                                                                                            |
| `LOOP_WATCHDOG_METRICS_TOKEN`              | Watchdog, monitoring                     | Optional read-only credential for its metrics                                                                                                                                                                                                                                  |
| `LOOP_GATEWAY_ADDR`                        | Gateway                                  | Listen address, defaults to `:8081`                                                                                                                                                                                                                                            |
| `LOOP_GATEWAY_ALLOWED_ORIGINS`             | Gateway                                  | Comma-separated exact browser origins including scheme and port                                                                                                                                                                                                                |
| `LOOP_GATEWAY_URL`                         | Host                                     | Browser-facing gateway base used by the v2 mux                                                                                                                                                                                                                                 |
| `LOOP_WORKER_URL`                          | Host                                     | Worker base URL                                                                                                                                                                                                                                                                |
| `LOOP_DEPLOYMENT_ID`                       | Host, workers, watchdog, device gateways | Stable execution namespace shared by all replicas                                                                                                                                                                                                                              |
| `LOOP_CHECKPOINT_REDIS_URL`                | Workers, watchdog, local device gateways | Required private Redis endpoint, TLS outside loopback                                                                                                                                                                                                                          |
| `LOOP_GATEWAY_ADMIN_TOKEN`                 | Gateway, operator                        | Optional private admin credential                                                                                                                                                                                                                                              |
| `LOOP_ADMIN_TOKEN`                         | Host, operator                           | Separate credential for persistent administrative commands                                                                                                                                                                                                                     |
| `LOOP_DEVICE_GATEWAY_INTERNAL_URL`         | Worker                                   | Private base of the gateway that serves devices. Without it the host makes the calls of devices                                                                                                                                                                                |
| `GATEWAY_REQUEST_SECRET`                   | Host, worker, gateway                    | Optional, the same value as on the host. Sent as `x-lobe-gateway-secret` to every gateway they call, so that a proxy or WAF in front of it can let them through                                                                                                                |
| `LOOP_DEVICE_GATEWAY_URL`                  | Host                                     | Device-facing base for the new route                                                                                                                                                                                                                                           |
| `LOOP_DEVICE_RECEIPT_TOKEN`                | Host, standalone gateway                 | Authenticated asynchronous device receipts                                                                                                                                                                                                                                     |
| `LOOP_DEVICE_GRANT_TOKEN`                  | Host, device gateway                     | Optional independent credential to check shared Workspace terminal grants                                                                                                                                                                                                      |

Without both trace buckets nothing is recorded, and one alone fails the start.

`loop/upstream` sends the model requests and reads variables of the
LobeHub server. Give the worker the values the host has:

| Variable                                                      | Meaning                                                                                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `KEY_VAULTS_SECRET`, `KEY_VAULTS_FALLBACK_SECRET`             | Open the sealed credentials of a route                                                          |
| `SSRF_ALLOW_PRIVATE_IP_ADDRESS`, `SSRF_ALLOW_IP_ADDRESS_LIST` | Private addresses that endpoints and links typed by users may reach                             |
| `NODE_USE_ENV_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` | HTTP proxy. Most providers use it only when the first one is `1` or `NODE_ENV` is `development` |
| `API_KEY_SELECT_MODE`                                         | How one of several comma-separated keys is chosen                                               |
| `ANTHROPIC_CLIENT_TIMEOUT`                                    | How long an Anthropic endpoint may take to start its answer                                     |

The host offers the engine once `LOOP_WORKER_URL` and the other settings are
there. Without that address every conversation runs on the TypeScript engine.
Use a separate terminal for each service.

```sh
go run ./cmd/gateway
go run ./cmd/loop-worker
go run ./cmd/loop-watchdog
```

After SIGTERM a worker takes no more turns. Answers of models are finished
however long they take, and tools get 10 minutes. The termination grace period
of the platform should allow for that; a turn that is cut off goes on
elsewhere. The watchdog puts turns that nobody works on back into the queue,
ends those that cannot go on, and logs an alert for every condition that needs
a person. Run at least two replicas of it.

Each service exposes `GET /healthz` and `GET /readyz`. Restrict worker
Connect RPCs to the private network. The gateway accepts
browser subscriptions on `/v2/ws` and authenticated worker connections on
`/internal/v1/publish`. Do not log request queries containing tickets.

```sh
docker build -t loop .
docker run --env-file worker.env -p 8080:8080 loop /loop-worker
docker run --env-file gateway.env -p 8081:8081 loop /loop-gateway
docker run --env-file watchdog.env -p 8082:8082 loop /loop-watchdog
```

One image contains the three services, and the command says which one starts.
Without a command the container does not start. The services stay separate:
give each its own variables and rights, and scale it on its own. They run as
UID 65532 with no writable volume. Protect the Redis
database and backups as sensitive application data. They can contain
messages and tool results. A worker publishes a terminal event after the end
of the turn is stored. The separate gateway keeps a
bounded replay window. A gap requires a fresh authorized host view.

## Durable execution

Use a dedicated, private Redis 7+ or Valkey with enough headroom for concurrent
working sets. Use `rediss://` outside loopback. Keep it separate from the legacy
Upstash service. What it promises decides what a failure of Redis costs:

- **Your own server (recommended settings):** `appendonly yes`,
  `appendfsync always` and `maxmemory-policy noeviction`. A turn then continues
  from its last recorded step after Redis restarts, and nothing is evicted.
- **A serverless service, such as the ElastiCache Serverless for Valkey that
  LobeHub Cloud uses:** neither setting can be chosen. Put the user name and the
  password into the URL and use database 0. The service handles its own failovers,
  but it can lose writes it has just confirmed. A turn may then continue from a
  slightly earlier step, and the watchdog marks a turn as failed when all of its
  state is gone. It is not started again. Messages already in PostgreSQL are not
  affected. The service evicts only keys that expire. The keys of a running turn
  do not, but the records of calls to devices do, so do not set a storage limit.
  Watch the usage with an alert instead. `loop_watchdog_redis_used_bytes` has it when
  the user of the watchdog may run `INFO`; there is no `redis_limit_bytes` then.

For a disposable local test:

```sh
docker run --rm -p 127.0.0.1:16388:6379 redis:7-alpine \
  redis-server --appendonly yes --appendfsync always --maxmemory-policy noeviction
export LOOP_CHECKPOINT_REDIS_URL=redis://127.0.0.1:16388/0
export LOOP_DEPLOYMENT_ID=local
```

LobeHub Server calls `TurnService.Start` with everything the turn needs. The
worker acknowledges after Redis records the turn and schedules it. Only the
first `Start` of a turn counts, and a retry returns the recorded acceptance.
`Signal` adds what users and tools send while it runs. Every replica can find
due turns without a notification. Keep the deployment identity and Redis
endpoint stable across restarts. The service fails closed when the store is
unavailable. When a worker dies, another one continues from the last recorded
step and asks the model again for an answer that was not finished.

Most of what a request tells comes with `Start` or with the result of a tool.
Before a request that describes the cloud sandbox, and once after a summary has
replaced the history, the worker also asks LobeHub Server what changed in the
meantime, such as files a user uploaded. It does the same while a request shows
the model something that can change without a call, such as the title of the
topic or the list of other agents. While the server is away, that request waits
for it. The worker does not ask when the request has none of these. See `look_again`
in the [contract of the host](../../apps/server/src/services/agentLoop/host/CONTRACT.md#internal-calls).

Update the workers before LobeHub Server. A worker from before `look_again` does
not know where a newer server puts what a request tells of the sandbox. A new
worker does not ask a server that does not offer it.

For tests, set `GO_TEST_REDIS_URL` and `GO_TEST_DATABASE_URL` to disposable
loopback databases, the second one a PostgreSQL with pgvector (see
[the module's README](../README.md#tests)). Tests that need a missing one are
skipped, except in CI.

The following opt-in check runs real process crashes with disposable Docker
Redis instances.

```sh
LOOP_TEST_REDIS_RESTART=1 go test -race -count=1 -v ./agent/device \
  -run '^TestGatewayProcessAndRedisRestart$'
```

## Tool execution and recovery

For the standalone device authority, set `LOOP_DEVICE_RECEIPT_TOKEN`,
`LOOP_HOST_URL`, `LOOP_DEPLOYMENT_ID` and `LOOP_CHECKPOINT_REDIS_URL` on the
gateway. Redis records session epochs, dispatch identities and pending
callbacks. A connected device does not allocate a worker slot. The host
issues short-lived device and terminal tickets. A terminal ticket opens its
terminal once. Publish device routes only
on the device-facing ingress. Keep `/internal/` private.

A turn that waits for a person keeps no worker slot and no connection to the
gateway. Restricted views receive only status and revision notifications and
must reauthorize through the host to fetch persisted content.

Recording a trace is separate from recovery. A missing trace cannot cause a
model request or tool write to run again.

## Trace storage

The worker records running turns in the bucket of `LOOP_TRACE_S3_*` under
`agent-traces/v1/`, and writes finished ones to the bucket of `LOOP_TRACE_R2_*`
in the format and place LobeHub has always used. Endpoints need HTTPS outside
loopback. Limit the credentials of the first bucket to that prefix. Use a store
with atomic `If-None-Match: *` writes and SHA-256 checksums, and configure
lifecycle expiry as a backstop. Temporary storage failures delay the recording
while turns continue running.

## Metrics and logs

The worker, the watchdog and the gateway serve Prometheus metrics at
`GET /metrics` on `LOOP_METRICS_ADDR`. The address needs no credential and must
not be public. The paths with a token serve the same: the worker's and the
watchdog's `/internal/v1/metrics`, and the gateway's `/internal/v1/admin/metrics`.

| Series                            | Content                                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `lobehub_agent_*{engine="go-v1"}` | What means the same in both engines. LobeHub Server exports them with `engine="legacy"`                                           |
| `loop_worker_*`                   | Waiting turns, leases, takeovers, events for the host, traces, and calls to Redis, the database and the host                      |
| `loop_watchdog_*`                 | The queue, turns that are not settled, traces that are not written, how much Redis holds, and what the watchdog repaired or ended |
| `loop_gateway_*`                  | Connections, publishers, devices, bridges                                                                                         |
| `loop_build_info`                 | 1, with `service`, `deployment`, `release` and `version`. Join it with the others by `instance`                                   |

[`metrics/shared.json`](metrics/shared.json) names the series and labels that
both engines have, and [`metrics/stream.json`](metrics/stream.json) what they
report of the same events. Tests on both sides read them. Do not give one of
these names to a number that means something else in one engine.

- No label holds an ID or a model. A provider or trigger that is not in the list becomes `other`.
- `loop_gateway_running` and `loop_gateway_retained` count the whole cluster in every replica. Use `max`, not `sum`.
- A human answer continues the same run here and begins a new one in the previous engine, so compare rates of failure rather than numbers of runs.

All three write JSON lines to the standard error output, with the levels of pino
(20 debug, 30 info, 40 warn, 50 error) and `engine`, `service`, `deployment`,
`release` and `version`. A line about a run has its ID as `operationId`, which
is the `operationId` in LobeHub Server's log and the ID in `lh trace op`:

| Message                                                         | From    | Says                                                                                                |
| --------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `a turn was taken in`, `a turn was not taken in`                | Worker  | Whether a run that LobeHub Server sent was accepted                                                 |
| `agent.step`                                                    | Worker  | One step: what it did and how long. Subject to `AGENT_LOOP_LOG_SAMPLE_RATE`                         |
| `agent.run`                                                     | Worker  | The run ended or waits: status, reason, whose fault, steps, tokens, cost. Subject to the same share |
| `a worker publishes a run`, `a worker stopped publishing a run` | Gateway | From when to when clients could see it live, and how many events                                    |
| `a device was called`                                           | Gateway | A call that was sent to a device, and what became of it                                             |

Neither has the text of a conversation, arguments or results of tools, or
credentials. The query of an address is removed.

## Optional bridge routes

Omit all bridge settings for a standalone installation. Either role can instead
use a WebSocket peer. Provide each configured role with its own secret of at
least 32 bytes and a route version matching the peer. Non-local URLs require
WSS. The connection opens on demand and closes after the last active stream
and the short idle grace period.

| Role   | URL                      | Secret                     | Version (default 1)          |
| ------ | ------------------------ | -------------------------- | ---------------------------- |
| Agent  | `LOOP_AGENT_BRIDGE_URL`  | `LOOP_AGENT_BRIDGE_TOKEN`  | `LOOP_AGENT_BRIDGE_VERSION`  |
| Device | `LOOP_DEVICE_BRIDGE_URL` | `LOOP_DEVICE_BRIDGE_TOKEN` | `LOOP_DEVICE_BRIDGE_VERSION` |

Point clients at the selected authority for each role. A device bridge owns
device delivery, so leave the local device receipt credential off
the Go gateway in that mode. A disconnected peer cannot switch a turn to a
different authority. Keep the legacy gateway address unchanged.

The optional `/internal/v1/admin` routes expose stats, metrics, operation and
device lists, events and short-lived operation tickets. Stopping an operation
uses the host's durable command endpoint. Dropping a socket only disconnects
that session.
See [gateway deployment and routing](../gateway/README.md) for peer negotiation,
authorization, relay draining and connection limits.

The host asks a gateway that serves devices itself which ones are connected.
The request carries `LOOP_DEVICE_RECEIPT_TOKEN` and names up to 64 devices that
one user enrolled, either as personal ones or in the given workspace. The host
checks who may see them.

```sh
curl -X POST "$GATEWAY/internal/v1/devices/presence" \
  -H "Authorization: Bearer $LOOP_DEVICE_RECEIPT_TOKEN" \
  -d '{"userId":"user","workspaceId":"","deviceIds":["laptop","studio"]}'
# {"devices":[{"deviceId":"laptop","authority":"go","routeVersion":1,"sessionEpoch":7,"platform":"darwin","capabilities":{"loopMcpV1":true}}]}
```

Devices that are not listed are offline. A status of 503 means that the gateway
could not find out, for example without Redis. Wait 3.5 seconds at most. A
gateway with a device bridge does not have this route.

## Verify

```sh
# The tag leaves out the lookup of a system libwebp. The images are built with
# it, and a Linux build of the worker without cgo fails when it is missing.
go test -race -tags nodynamic ./...
go vet -tags nodynamic ./...
# Optional product-client test with Bun and an installed, compatible checkout
LOBEHUB_CHECKOUT="$PWD/.." go test ./gateway -run TestProductMux -count=1
```

[Compare model requests](offline/README.md) tells how requests and whole turns are
compared with those of the TypeScript runtime.
