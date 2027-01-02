# Agent Runtime

The worker runs Agent Runtime of LobeHub: it asks the models, writes the
conversations to LobeHub's PostgreSQL and keeps running turns in a Redis of
its own. LobeHub Server assembles a turn and executes its tools. The Agent
Gateway and Device Hub carry events to clients and calls to devices, and the
watchdog looks after turns that nobody works on. None of them needs
Cloudflare. Run compatible versions of LobeHub Server and these services.

## Run locally

Use Go 1.26 or the targets in the [Dockerfile](../../Dockerfile). Commands run in
`go/`. The protocol between LobeHub Server and the worker is in
[`proto/lobehub/agentruntime`](../../../proto/lobehub/agentruntime).
Existing conversations continue using the original gateway. Expose only
`AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR` of the gateway through the public ingress, over WSS.
Protect internal RPCs and the publisher with a private network and TLS outside
a local machine.

Generate three independent random secrets of at least 32 bytes. Configure
each process with only its own secrets. Never expose them in client config.

| Variable                                                     | Used by                                  | Meaning                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `INTERNAL_TLS_DIR`, `INTERNAL_TLS_PORT`                      | Host, worker, gateway                    | The certificates by which these three know each other, instead of tokens. See [below](#certificates)                                                                                                                                                                                       |
| `AGENT_RUNTIME_SERVICE_TOKEN`                                | Host, worker                             | What the host shows the worker, and the worker shows the model gateway of a deployment that pays for models                                                                                                                                                                                |
| `AGENT_RUNTIME_HOST_RPC_URL`, `AGENT_RUNTIME_HOST_RPC_TOKEN` | Worker                                   | The host's port for internal calls, e.g. `http://127.0.0.1:3313`, and the credential for it. The host has them as `INTERNAL_RPC_PORT`, and as `agent-runtime` in `INTERNAL_RPC_TOKENS`. Without both it does not offer the engine. See [the other services](../../README.md#configuration) |
| `AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN`                        | Worker, gateway                          | Publish to this gateway only                                                                                                                                                                                                                                                               |
| `OIDC_SERVICE_URL`, `OIDC_SERVICE_TOKEN`                     | Host, gateway                            | The [OIDC service](../../README.md), if there is one: it signs the tickets that clients and devices show the gateway. Each has a credential of its own there                                                                                                                               |
| `JWKS_KEY`                                                   | Host                                     | Signs these tickets in a deployment without the OIDC service                                                                                                                                                                                                                               |
| `AGENT_RUNTIME_GATEWAY_JWKS_URL`                             | Gateway                                  | Where the gateway then gets the public keys, e.g. `http://127.0.0.1:3010/oidc/jwks`                                                                                                                                                                                                        |
| `AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR`                          | Gateway                                  | Second listener, with only the routes of clients and devices. Point the public ingress at it                                                                                                                                                                                               |
| `AGENT_RUNTIME_HOST_URL`                                     | Worker, local device gateway             | The host's application port, e.g. `http://127.0.0.1:3010`: the model gateway, and the receipts of devices. A worker with a certificate does not need it: it finds the model gateway at `AGENT_RUNTIME_HOST_RPC_URL`                                                                        |
| `AGENT_RUNTIME_GATEWAY_INTERNAL_URL`                         | Worker                                   | Private gateway HTTP(S) base, e.g. `http://127.0.0.1:8081`. The worker sends its output there and calls devices. The host makes the calls of devices when that gateway serves none                                                                                                         |
| `AGENT_RUNTIME_WORKER_ADDR`                                  | Worker                                   | Listen address for callers with a token, defaults to `:8080`. Closed in a worker that has a certificate and no `AGENT_RUNTIME_SERVICE_TOKEN`                                                                                                                                               |
| `GOMEMLIMIT`                                                 | Worker                                   | Memory the process should stay below. Without it, five sixths of the limit of the container, or 2 GiB when that has none. Decides how many turns run at once, see [How many turns a worker runs](#how-many-turns-a-worker-runs)                                                            |
| `AGENT_RUNTIME_METRICS_ADDR`                                 | Worker, watchdog, gateway                | Listen address of `GET /metrics`, `GET /healthz` and `GET /readyz`, defaults to `:9090`. Give each program its own to run several on one computer. See [Metrics and logs](#metrics-and-logs)                                                                                               |
| `AGENT_RUNTIME_LOG_SAMPLE_RATE`                              | Host, worker                             | Share of the runs, 0 to 1, whose lines `agent.step` and `agent.run` are logged. Defaults to 1. Both engines pick the same runs                                                                                                                                                             |
| `DATABASE_URL`                                               | Worker, watchdog                         | LobeHub's database. Use an account of its own with the rights in [grants.sql](store/grants.sql): the rows of all tables, like LobeHub Server, but not the tables themselves. Apply it as the role that creates the tables. It covers later tables too; its earlier versions did not        |
| `AGENT_RUNTIME_RELEASE`                                      | Worker, watchdog, gateway                | Equal for all replicas of one rollout. Turns that a worker leaves behind avoid its release for a while. The logs and metrics name it                                                                                                                                                       |
| `AGENT_RUNTIME_S3_*`                                         | Worker                                   | Private bucket for the recordings of running turns: `ENDPOINT`, `REGION`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY` and optionally `ENABLE_PATH_STYLE`. Recordings expire, so the bucket must hold nothing else                                                                       |
| `S3_*`                                                       | Worker                                   | The bucket where LobeHub has always kept its traces, with the values and defaults of the host. Finished traces are written there and never removed                                                                                                                                         |
| `AGENT_RUNTIME_GATEWAY_ADDR`                                 | Gateway                                  | Private listen address with every route, defaults to `:8081`                                                                                                                                                                                                                               |
| `AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS`                      | Gateway                                  | Comma-separated exact browser origins including scheme and port                                                                                                                                                                                                                            |
| `AGENT_RUNTIME_GATEWAY_URL`                                  | Host                                     | Where clients follow turns, only when they reach this gateway themselves. By default they use `AGENT_GATEWAY_URL`, which has to be bridged to it                                                                                                                                           |
| `AGENT_RUNTIME_WORKER_URL`                                   | Host                                     | Worker base URL                                                                                                                                                                                                                                                                            |
| `AGENT_RUNTIME_DEPLOYMENT_ID`                                | Host, workers, watchdog, gateways        | Only for several deployments that share a Redis or a database. The default is `lobehub`. It is stored with every turn, so do not change it later                                                                                                                                           |
| `AGENT_RUNTIME_REDIS_URL`                                    | Workers, watchdog, local device gateways | Required private Redis endpoint, TLS outside loopback. See [durable execution](#durable-execution)                                                                                                                                                                                         |
| `AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN`                          | Gateway, operator                        | Optional private admin credential                                                                                                                                                                                                                                                          |
| `AGENT_RUNTIME_ADMIN_TOKEN`                                  | Host, operator                           | Separate credential for persistent administrative commands                                                                                                                                                                                                                                 |
| `AGENT_RUNTIME_DEVICE_GATEWAY_INTERNAL_URL`                  | Host                                     | Private base of the gateway that serves devices, when devices connect to another address                                                                                                                                                                                                   |
| `GATEWAY_REQUEST_SECRET`                                     | Host, worker, gateway                    | Optional, the same value as on the host. Sent as `x-lobe-gateway-secret` to every gateway they call, so that a proxy or WAF in front of it can let them through                                                                                                                            |
| `AGENT_RUNTIME_DEVICE_GATEWAY_URL`                           | Host                                     | Device-facing base for the new route                                                                                                                                                                                                                                                       |
| `AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN`                         | Host, standalone gateway                 | Authenticated asynchronous device receipts                                                                                                                                                                                                                                                 |
| `AGENT_RUNTIME_DEVICE_GRANT_TOKEN`                           | Host, device gateway                     | Optional independent credential to check shared Workspace terminal grants                                                                                                                                                                                                                  |

Without `AGENT_RUNTIME_S3_*` nothing is recorded, whatever `S3_*` says. With it the
worker does not start unless `S3_*` is complete and names another bucket.

`internal/agentruntime/modelclient` sends the model requests and reads variables of the
LobeHub server. Give the worker the values the host has:

| Variable                                                                                | Meaning                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `KEY_VAULTS_SECRET`, `KEY_VAULTS_FALLBACK_SECRET`                                       | Open the sealed credentials of a route                                                                                                                                                                       |
| `SSRF_ALLOW_PRIVATE_IP_ADDRESS`, `SSRF_ALLOW_IP_ADDRESS_LIST`                           | Private addresses that endpoints and links typed by users may reach. A deployment that serves strangers needs `SSRF_ALLOW_PRIVATE_IP_ADDRESS=0`: without a value endpoints may be private, and links may not |
| `NODE_USE_ENV_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`                           | HTTP proxy. Most providers use it only when the first one is `1` or `NODE_ENV` is `development`                                                                                                              |
| `API_KEY_SELECT_MODE`                                                                   | How one of several comma-separated keys is chosen                                                                                                                                                            |
| `ANTHROPIC_CLIENT_TIMEOUT`                                                              | How long an Anthropic endpoint may take to start its answer                                                                                                                                                  |
| `MODEL_FIRST_CHUNK_TIMEOUT`, `MODEL_STREAM_IDLE_TIMEOUT`, `MODEL_SLOW_RESPONSE_TIMEOUT` | How long a provider of a user may be silent, or answer with next to nothing, before the call is stopped                                                                                                      |

The host offers the engine once `AGENT_RUNTIME_WORKER_URL` and the other settings are
there. Without that address every conversation runs on the TypeScript engine.
Use a separate terminal for each service.

```sh
go run ./cmd/agent-runtime-gateway
AGENT_RUNTIME_METRICS_ADDR=:9091 go run ./cmd/agent-runtime-worker
AGENT_RUNTIME_METRICS_ADDR=:9092 go run ./cmd/agent-runtime-watchdog
```

After SIGTERM a worker takes no more turns. Answers of models are finished
however long they take, and tools get 10 minutes. All of it ends after 59
minutes, and a turn that is cut off goes on elsewhere. [Every service stops the
same way](../../README.md#how-a-service-stops), which also says how long the
platform has to wait for each. The watchdog finishes the checks that have begun.
It puts turns that nobody works on back into the queue,
ends those that cannot go on, and logs an alert for every condition that needs
a person. Run at least two replicas of it.

Each service answers `GET /healthz` and `GET /readyz` next to its metrics, from
before it takes work until the last of it is done. Point probes there. With
service tokens the worker and the gateway answer them on their main port as
well; with certificates only, the main port of the gateway has just `/healthz`,
for a load balancer. Restrict worker Connect RPCs to the
private network. The gateway accepts
browser subscriptions on `/v2/ws` and authenticated worker connections on
`/internal/v1/publish`. Do not log request queries containing tickets.

```sh
version=$(jq -r .version ../package.json)
docker build --build-arg "LOBEHUB_VERSION=$version" -t agent-runtime .
docker run --env-file worker.env -p 8080:8080 agent-runtime /worker
docker run --env-file gateway.env -p 8081:8081 agent-runtime /gateway
docker run --env-file watchdog.env -p 9090:9090 agent-runtime /watchdog
```

Some providers are told the version of LobeHub Server, so the image has to be
built with the version in `package.json` of the same commit. A worker without
one, such as that of `go run`, warns at the start and says `0.0.0-unknown`.
`-ldflags "-X github.com/lobehub/lobehub/go/internal/settings.version=$version"`
gives it one.

One image contains the three services, and the command says which one starts.
Without a command the container does not start. The services stay separate:
give each its own variables and rights, and scale it on its own. They run as
UID 65532 with no writable volume. Protect the Redis
database and backups as sensitive application data. They can contain
messages and tool results. A worker publishes a terminal event after the end
of the turn is stored. The separate gateway keeps a
bounded replay window. A gap requires a fresh authorized host view.

### Certificates

The host, the worker and the gateway can know each other by
[certificates](../../README.md#certificates-instead-of-tokens) instead of tokens.
Give each its own `INTERNAL_TLS_DIR`, in the names of `lobehub`, `agent-runtime`
and `agent-runtime-gateway`, and use `https://` in `AGENT_RUNTIME_WORKER_URL`,
`AGENT_RUNTIME_HOST_RPC_URL` and `AGENT_RUNTIME_GATEWAY_INTERNAL_URL`, with the
port where callers show a certificate. Then these can go:
`AGENT_RUNTIME_SERVICE_TOKEN`, `AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN`,
`AGENT_RUNTIME_HOST_RPC_TOKEN`, and `INTERNAL_RPC_PORT` and `INTERNAL_RPC_TOKENS`
of the host. The watchdog calls none of them and needs no certificate.

A service that still has its tokens takes both kinds of callers, each on its own
port, so the addresses can change one after the other.

## Durable execution

Use a private Redis 7+ or Valkey with enough headroom for concurrent working
sets, and `rediss://` outside loopback. LobeHub may use the same instance. Every
key and channel of the agent engine starts with `agent:`, so give it an account of
its own that reaches `agent:*` and nothing else, or make sure that no other
program uses this prefix. The second part says what a key is for: these services
have those in [`internal/redisdb`](../redisdb/keys.go), LobeHub Server has `approval`,
`child`, `steer`, `tool` and `turn`, and neither reads or writes keys of the other.
Memory and the settings below are shared by everyone on an instance. What it
promises decides what a failure of Redis costs:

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
  Watch the usage with an alert of the service instead: its `INFO` does not say how
  much it holds, so the watchdog has no metric of it.

The keys of a turn share one hash slot, and so do those of a device. No script,
transaction or command uses keys of two slots, so a service in cluster mode with
a single endpoint works, too. A list that names many turns only reminds the
workers to look. The record of the turn decides, and the watchdog repairs a list
that lost an entry.

Redis holds what running turns need and nothing else. A value of 1 MiB or more,
such as the texts of many files, is compressed. One that is still that large is
kept in the bucket of `AGENT_RUNTIME_S3_*` under `agent-content/v1/` until its
turn ends. Without that bucket it stays in Redis. A message that waits for a
running turn is compressed, but always stays in Redis: the end of the turn
returns it there, and must not depend on the bucket. Those of a turn may have
32 MiB together, before they are compressed. A start is refused, to be
repeated, while its content cannot be stored. A turn that cannot read its
content is tried again with growing pauses, and can be stopped at any time
without the bucket.

A model request whose connection to the model gateway fails goes out again under
a new `llmCallId`, and the answer starts over: another instance of the host can
serve it. That is no attempt of the model. A gateway that had the request may
have asked a vendor, so that happens at most five times in a row. One that cannot
be reached is asked for ten minutes, with pauses of up to five seconds. What the
engine asks the host before it sends the request again counts towards that time.
At any other moment such a question waits until a host answers. A stop ends
every one of these waits. The worker sends
`Agent-Runtime-Interruption: marked`. A gateway that answers with the same header
ends an answer that its vendor broke off with a mark, and a connection that ends without
one is the gateway's. An answer without the header does not go out again once it
began, because nobody can tell who broke it off.

The worker sends `Agent-Runtime-Error-Body: marked` as well. The gateway relays the
error of a vendor as it came, because the worker decides by it whether to try
again. What the host adds for the reader of that error, such as the id of its
record, follows at the end of the answer behind a mark. The worker takes it off
and stores it with the error. A gateway without this header adds nothing, and the
error is stored without those fields.

`Start` accepts up to 128 MiB. A worker allows four times that size for a large
turn, and takes several of them together only while they fit into two thirds of
its memory.

## How many turns a worker runs

As many as fit into its memory: how much a turn takes depends on the length of
its conversation. A worker measures what the kernel counts against its
container without the file cache, which is also what Kubernetes shows and
scales by, and compares it with `GOMEMLIMIT`:

| Memory in use | `GOMEMLIMIT=3400MiB` | What the worker does                                         |
| ------------- | -------------------- | ------------------------------------------------------------ |
| up to 65%     | 2200 MiB             | Takes turns of any size                                      |
| up to 82%     | 2800 MiB             | Collects garbage, takes turns that fit into the rest         |
| above 82%     |                      | Takes no more turns. Others do, or they wait                 |
| above 94%     | 3200 MiB             | If that is not enough, asks the largest turn to go elsewhere |

A turn leaves at its next step, not before it did one here, and the last one
never does. One that was just taken counts with an estimate until its history is
loaded. No worker runs more than 512 turns.

- Give the container a memory limit, and set `GOMEMLIMIT` to about five sixths of
  it. The rest is for what Go does not count and for the time between two
  measurements. A worker never goes by more than that, also when `GOMEMLIMIT` is
  higher or missing. Without either it goes by 2 GiB, so a machine with less
  memory needs one of them.
- Add workers on the average of their memory, at most 2000 MiB for a
  `GOMEMLIMIT` of 3400 MiB. NOTICE: a target above that lets turns
  wait while no worker is added, because Kubernetes ignores the last 10 %.
- Add them on CPU as well: many short conversations need little memory.

For a disposable local test:

```sh
docker run --rm -p 127.0.0.1:16388:6379 redis:7-alpine \
  redis-server --appendonly yes --appendfsync always --maxmemory-policy noeviction
export AGENT_RUNTIME_REDIS_URL=redis://127.0.0.1:16388/0
export AGENT_RUNTIME_DEPLOYMENT_ID=local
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
in the [contract of the host](../../../apps/server/src/services/goAgentRuntime/host/CONTRACT.md#internal-calls).

Update the workers before LobeHub Server. A worker from before `look_again` does
not know where a newer server puts what a request tells of the sandbox. A new
worker does not ask a server that does not offer it.

A database that does not answer is asked again for as long as it takes. One that
refuses a change never keeps a turn running:

- **What the row says** (SQLSTATE classes 22, 23 and 54): the turn ends at once
  with the error `pg_<code>`. Only this change is given up, the others are made.
- **Anything else**, such as a missing right or column, and errors inside of the
  database (class XX): the turn is tried again like after a crash, so that it goes
  on once the deployment is repaired. After the last try, or when the user stops
  it, it ends in the same way.
- **A summary:** the turn goes on without it.
- **The end itself:** it is stored without usage and error details. When that is
  refused too, or the worker cannot even claim the turn, it is tried every 15
  minutes and the watchdog raises `crash-loop`.

The log and the error name the code, table and constraint, and never the message
of the database, which can quote the row.

For tests, set `GO_TEST_REDIS_URL` and `GO_TEST_DATABASE_URL` to disposable
loopback databases, the second one a PostgreSQL with pgvector (see
[the module's README](../../README.md#tests)). Tests that need a missing one are
skipped, except in CI.

The following opt-in check runs real process crashes with disposable Docker
Redis instances.

```sh
AGENT_RUNTIME_TEST_REDIS_RESTART=1 go test -race -count=1 -v ./internal/devicegateway \
  -run '^TestGatewayProcessAndRedisRestart$'
```

## Tool execution and recovery

For the standalone device authority, set `AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN`,
`AGENT_RUNTIME_HOST_URL`, `AGENT_RUNTIME_DEPLOYMENT_ID` and `AGENT_RUNTIME_REDIS_URL` on the
gateway. Redis records session epochs, dispatch identities and pending
callbacks. A connected device takes no memory of a worker. The host
issues short-lived device and terminal tickets. A terminal ticket opens its
terminal once. Devices connect to `AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR`. Everything else
stays private.

A turn that waits for a person runs on no worker and keeps no connection to the
gateway. Restricted views receive only status and revision notifications and
must reauthorize through the host to fetch persisted content.

Recording a trace is separate from recovery. A missing trace cannot cause a
model request or tool write to run again.

## Trace storage

The worker records running turns in the bucket of `AGENT_RUNTIME_S3_*` under
`agent-traces/v1/`, next to the [large contents](#durable-execution), and writes finished ones to the bucket of `S3_*`
in the format and place LobeHub has always used. Endpoints need HTTPS outside
loopback. Limit the credentials of the first bucket to these two prefixes. They
need to read, write, list and delete. Use a store
with atomic `If-None-Match: *` writes and SHA-256 checksums, and configure
lifecycle expiry as a backstop. Temporary storage failures delay the recording
while turns continue running.

## Models that only a device reaches

Some providers are called from a device of the user, such as Ollama on the
laptop. The worker builds the request like any other and sends it to
`HostService.RelayModelCall`. The host has a client run it, through the same
relay as the previous engine, and streams the output back. The worker neither
knows the device nor reads the Redis of LobeHub.

- A request has no limit in total. It fails when nobody takes it within 15
  seconds, when the first output takes 120 seconds, or when 60 seconds pass
  without any.
- Without a client the turn parks as `waiting_for_client` and holds no worker
  slot. It goes on when a client reports, and ends when the wait is over.
- After a worker or the host is gone, the call goes out again under a new
  `call_id`. The host withdraws the one before, and nothing it still says is
  read.
- Clients get these calls through the gateway they follow runs at. One without
  the relay routes for runs of this engine makes the call fail with
  `relay_unsupported`. Where the settings already show that, new topics start on
  the previous engine.

## Metrics and logs

The worker, the watchdog and the gateway serve Prometheus metrics at
`GET /metrics` on port 9090, and nowhere else. The port also has the health
checks. It asks for no credential, so let only the monitoring and the platform
reach it.

| Series                            | Content                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `lobehub_agent_*{engine="go-v1"}` | What means the same in both engines. LobeHub Server exports them with `engine="legacy"`                      |
| `agent_runtime_worker_*`          | Waiting turns, leases, takeovers, events for the host, traces, and calls to Redis, the database and the host |
| `agent_runtime_watchdog_*`        | The queue, turns that are not settled, traces that are not written, and what the watchdog repaired or ended  |
| `agent_runtime_gateway_*`         | Connections, publishers, devices, bridges                                                                    |
| `agent_runtime_notifications_*`   | Notifications that Redis did not take, from all three. The work goes on, but it is noticed later             |
| `agent_runtime_build_info`        | 1, with `service`, `deployment`, `release` and `version`. Join it with the others by `instance`              |

[`metrics/shared.json`](metrics/shared.json) names the series and labels that
both engines have, and [`metrics/stream.json`](metrics/stream.json) what they
report of the same events. Tests on both sides read them. Do not give one of
these names to a number that means something else in one engine.

- No label holds an ID or a model. A provider or trigger that is not in the list becomes `other`.
- `agent_runtime_notifications_failed_total` counts every `PUBLISH` that a Go service sends itself. One in a script fails with its script, and is not in it.
- `agent_runtime_gateway_running` and `agent_runtime_gateway_retained` count the whole cluster in every replica. Use `max`, not `sum`.
- A model call that a device answers counts like any other. It is no attempt while it waits for a client, or when the host left it and it goes out again. The same goes for one that its model gateway left.
- A human answer continues the same run here and begins a new one in the previous engine, so compare rates of failure rather than numbers of runs.

All three write JSON lines to the standard error output, with the levels of pino
(20 debug, 30 info, 40 warn, 50 error) and `engine`, `service`, `deployment`,
`release` and `version`. A line about a run has its ID as `operationId`, which
is the `operationId` in LobeHub Server's log and the ID in `lh trace op`:

| Message                                                         | From    | Says                                                                                                                                                                                                               |
| --------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `a turn was taken in`, `a turn was not taken in`                | Worker  | Whether a run that LobeHub Server sent was accepted                                                                                                                                                                |
| `agent.step`                                                    | Worker  | One step: what it did and how long. Subject to `AGENT_RUNTIME_LOG_SAMPLE_RATE`. `sourceChecks` has how often it asked what it may still read, how long that took (`ms`), and the part of LobeHub Server (`hostMs`) |
| `the host and the engine judge a source differently`            | Worker  | Both were asked twice, and differ about one source. Only when they are compared, see [Who judges the sources](#who-judges-the-sources)                                                                             |
| `agent.run`                                                     | Worker  | The run ended or waits: status, reason, whose fault, steps, tokens, cost. Subject to the same share                                                                                                                |
| `a worker publishes a run`, `a worker stopped publishing a run` | Gateway | From when to when clients could see it live, how many events, and in how many `calls` to the edge                                                                                                                  |
| `the gateway has the end of a turn`                             | Worker  | How long the end was on its way (`ms`), and how many events waited before it (`behind`)                                                                                                                            |
| `a device was called`                                           | Gateway | A call that was sent to a device, and what became of it                                                                                                                                                            |

`agent.run` also says why this engine has the run, in the fields LobeHub Server
uses in its own `agent.run` line for a run of the previous engine:

| `engineBy`         | Engine   | The run                                                                         |
| ------------------ | -------- | ------------------------------------------------------------------------------- |
| `draw_hit`         | Go       | Its topic drew with this round, and the rollout brought it here                 |
| `draw_miss`        | previous | Its topic drew with this round, and stayed                                      |
| `rollout`          | Go       | A later round of a topic that the rollout brought                               |
| `rollout_fallback` | previous | Such a round, which this engine could not have. `engineFallback` has the reason |
| `chosen`           | Go       | Somebody chose this engine, for the agent or in the topic                       |

`engineShare` is the share that was drawn against (`new-topics` or
`existing-topics`), and `enginePercent` its value at that time. To see whether
the rollout makes anything worse, compare `draw_hit` with `draw_miss` of the same
hours, share and percentage: only chance tells these rounds apart. Later rounds
have no such counterpart, so `rollout` only shows how they do by themselves. A
run without `engineBy` had nothing to do with the rollout.

Neither has the text of a conversation, arguments or results of tools, or
credentials. The query of an address is removed.

## Who judges the sources

While it builds a request, a turn asks which sources of its context were closed
or deleted since, and leaves out what came from them. It does not ask again when
it sends the request, or sends it once more: what is lost meanwhile is missing in
the next request. `TurnContext.source_check` says who answers, for the whole turn:

| `by`               | Who answers                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| absent, or unknown | LobeHub Server                                                                                                                                                                                          |
| `BY_HOST_COMPARED` | LobeHub Server. The worker judges them too, from the database and without holding up the turn. What both see differently twice is logged and counted in `agent_runtime_worker_source_comparisons_total` |
| `BY_ENGINE`        | The worker, and LobeHub Server is not asked                                                                                                                                                             |

With `BY_ENGINE` nothing goes to LobeHub Server instead, neither for the visitors
of a shared agent nor when the database fails:

- A question that the database does not answer is repeated after 100 ms, and then
  with longer pauses of up to 5 s. An attempt may take 3 s, the one that reads all
  messages of a conversation 15 s, and later ones up to 25 s.
- After 10 minutes, or 5 s in a turn that was stopped, the turn ends with an
  error. Nothing was sent to the model. Its line `agent.run` has the `errorType`
  `ContextSourcesUnchecked`, and `a turn ends because the database did not tell
about its sources` has the reason.
- A missing right on a table is no different: it can be granted meanwhile. The
  worker logs `runs cannot go on: the account of the workers may not read what
decides about a kind of source` as an error, with the kind. Apply
  [grants.sql](store/grants.sql) then.
- `a kind of source has no rule here, so it counts as revoked` names a kind that
  LobeHub Server or a worker of a later version recorded. See
  [CONTRACT.md](../../../apps/server/src/services/goAgentRuntime/host/CONTRACT.md)
  for how to introduce one.

`agent_runtime_worker_source_check_seconds` has how long a turn waited, by who
answered: `host` or `engine`. With `BY_ENGINE` it is always `engine`.

## Optional bridge routes

Omit all bridge settings for a standalone installation. Either role can instead
use a WebSocket peer. Provide each configured role with its own secret of at
least 32 bytes. The gateway and its peers have the version of the route in their
code, and refuse each other when it differs. Non-local URLs require WSS. The
connection opens on demand and closes after the last active stream and the short
idle grace period.

| Role   | URL                               | Secret                              |
| ------ | --------------------------------- | ----------------------------------- |
| Agent  | `AGENT_RUNTIME_AGENT_BRIDGE_URL`  | `AGENT_RUNTIME_AGENT_BRIDGE_TOKEN`  |
| Device | `AGENT_RUNTIME_DEVICE_BRIDGE_URL` | `AGENT_RUNTIME_DEVICE_BRIDGE_TOKEN` |

Point clients at the selected authority for each role. A device bridge owns
device delivery, so leave the local device receipt credential off
the Go gateway in that mode. A disconnected peer cannot switch a turn to a
different authority. Keep the legacy gateway address unchanged.

The optional `/internal/v1/admin` routes expose stats, metrics, operation and
device lists, events and short-lived operation tickets. Stopping an operation
uses the host's durable command endpoint. Dropping a socket only disconnects
that session.
See [gateway deployment and routing](../agentgateway/README.md) for peer negotiation,
authorization, relay draining and connection limits.

The host asks a gateway that serves devices itself which ones are connected.
The request carries `AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN` and names up to 64 devices that
one user enrolled, either as personal ones or in the given workspace. The host
checks who may see them.

```sh
curl -X POST "$GATEWAY/internal/v1/devices/presence" \
  -H "Authorization: Bearer $AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN" \
  -d '{"userId":"user","workspaceId":"","deviceIds":["laptop","studio"]}'
# {"devices":[{"deviceId":"laptop","authority":"go","routeVersion":1,"sessionEpoch":7,"platform":"darwin","capabilities":{"mcpV1":true}}]}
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
LOBEHUB_CHECKOUT="$PWD/.." go test ./internal/agentgateway -run TestProductMux -count=1
```

[Compare model requests](../parity/README.md) tells how requests and whole turns are
compared with those of the TypeScript runtime.
