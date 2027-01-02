# Redis business service

Import `redisService` from `@/server/services/redis`. Domains expose business operations;
callers do not choose a provider, prefix, key, SET options or claim lifetime.

- `agentStats.rememberProfile`: an agent's lifetime profile figures (tokens, delivered tasks,
  mean task time and tokens, daily tokens over the last year) per user, data scope and agent, five
  minutes. A miss or no Redis runs the aggregate over `agent_operations` directly.
- `deviceSystemInfo.remember`: principal/device scoped answers, three minute default freshness;
  callers may request a freshness bound through the existing gateway API.
- `edgeConfig.read`: Edge Config items in the private-network Redis at `CONFIG_REDIS_URL`, one
  `edge-config:<item>` key of JSON per item (no `REDIS_PREFIX`), read with one MGET. A missing
  key or invalid JSON reads as not set; a failed read throws, and the
  store is skipped for five seconds after it. Server code reads it through `EdgeConfig` from
  `@/server/services/edgeConfig`.
- `ephemeralSandbox`: per user and topic, when the conversation's temporary cloud sandbox was last
  used by the agent, last reached alive, and found recycled — kept 30 days, so the Files panel can say
  a sandbox is gone without starting a new one to find out. Reads answer `undefined` without Redis.
- `skillTools.remember`: connection scoped tool lists, ten minutes; empty/failed results are not cached.
- `workspaceRescan.claim`: one background scan per principal/device/directory for 45 seconds.
- `steerQueue`: follow-ups a user queued behind a running agent turn, per topic/thread, held for
  a day. Atomic append (bounded), drain and restore; the runtime drains it into the next turn.
  Writes return `undefined` without Redis, and the caller tells the client to send directly.
- `heteroControl`: control messages for a running heterogeneous agent session (Claude Code), per
  operation, handed out through its `waitHeteroSteer` poll. At most once: a claim pops the message
  and nothing re-queues it; unclaimed past its expiry it reads `expired`, and the run's reported
  result stays readable for an hour. Writes throw without Redis; reads answer `undefined`.
- `heteroTraceLog`: what a running heterogeneous agent printed, per operation — each ingest
  batch appended as a compressed entry, read back once when the run finishes and its trace is
  written, then deleted (a day after the last append at most). Its own `agentTrace` scope, so
  its circuit never touches the run leases. Every method throws without Redis; the recorder then
  keeps that batch in the snapshot store's partial instead.
- `modelWait`: that a model keeps a run of the previous engine waiting right now, per operation, so a
  window that joins or reloads can show it. Deleted once the model answers or the request is over;
  the process renews it every minute, and it is gone 150 seconds after that process.
- `openapi`: the public REST API's per-caller rate-limit windows (fixed, epoch-aligned) and
  `Idempotency-Key` records — a five minute in-flight claim, then the first response for 24 hours,
  per user and hashed key. Every method returns `undefined` without Redis; the REST layer then
  admits the request (fail open).
- `agentRuntimeHost`: what the replicas share about the tools they run for the Go agent engine — who runs a
  call, its reply for one hour, answers on their way to the process that waits for them, and
  cancellations as pub/sub messages. It takes the agent-runtime connection, because pub/sub needs
  one of its own. A server without Redis uses process memory. With `AGENT_RUNTIME_REDIS_URL`, the keys
  of a new turn are in the Redis of the Go agent engine, and in `REDIS_URL` without it. A turn may have
  begun under another rule: `metadata.turn.hostStore` says where its keys are, and `storeOf(turn)` is
  the only way to them. A turn that cannot reach its Redis fails with `Unavailable` and is tried
  again; it never falls back to `REDIS_URL` or memory. What belongs to no turn is in `stores.shared`.
  Claims of it are made in `stores.all`, in that order, while servers of the last version may run.
  The connection is `getEngineHostRedisClient()`: values may be megabytes, so it
  waits longer than `getEngineRedisClient()` does.
- `linear`: single-use OAuth state for "Connect Linear" (ten minutes, deleted on first read).
- `managedCredentialCommand`: a command and its credential reference (never the resolved env),
  bound to one device and principal for at most 60 seconds. Atomic `GETDEL` requires Redis 6.2+;
  neither issuance nor redemption falls back to process-local state.
- `gitHubRefs`: the commit a public GitHub ref points at, shared by every user's skill update
  check for five minutes. `record` replaces it with a commit an import just resolved live.
  Without Redis each check resolves live.
- `tweets`: what a public post on X said, shared by every user for half an hour, including that it
  is unavailable. A failed read is not remembered. Without Redis each read is live.
- `connectorOAuth`: how each connector OAuth flow ended (account and outcome), for ten minutes,
  read back by the window that started the flow. `null` without Redis.
- `agentDocumentIndex`: the agent-document index snapshot and change notes one conversation
  (topic/thread/agent) renders from, for a day. `undefined` without Redis; the runtime then
  takes a fresh snapshot every run.
- `skillIndex`: the skill-index snapshot and change notes one conversation
  (topic/thread/agent) renders `<available_skills>` from, for a day. `undefined` without Redis;
  the runtime then takes a fresh snapshot every run.
- `pageCollab`: a digest of the body each page's last room projection wrote, for a day, so the
  next projection can tell that something wrote the body outside the room. `null` without Redis.
- `agentSignal`: spend bounds for background self-iteration — classifier calls per user per UTC
  day, Skill Curator runs the nightly review starts per user per UTC day, self-feedback
  declaration slots per topic, manual triggers per user per hour, and the distinct topics one
  nightly review may cover. Its keys live in the `agent-signal` namespace
  next to the Agent Signal runtime stores. Each count returns `undefined` without Redis; the
  Agent Signal caller decides whether that fails open or closed.
- `taskRunDelivery`: one settle per operation for a Task run's `onComplete` redeliveries — a
  ten minute lease while settling, a three day marker once settled. `unavailable` without Redis;
  the webhook then settles anyway.
- `topicSummaryLease`: one background summary at a time per topic, for ten minutes at most, so a step
  QStash delivers again does not call the model while the first delivery still waits for it. Without
  Redis every run goes on; the write fence in the database then keeps the first summary.
- `topicSummaryBreaker`: stops the background topic summary from calling a model that keeps failing,
  per user, workspace, provider and model. Three failed calls in a row open it for 30 minutes; then
  one call goes through, and a failure doubles the pause, up to 24 hours. Closed without Redis; the
  retry limit each topic keeps in its metadata still bounds the calls.
- `agentIdentity`: replay claims on agent-account provider webhooks, one per provider event
  id, in the `agent-identity` namespace. `releaseWebhookEvent` gives a claim back when the
  delivery failed after it was claimed. Without Redis the claim falls back to a process-local one.
- `contextReplay`: the context-replay snapshot of each agent step, per user and message, for an
  hour (renewed on read), which every later step of the conversation replays its context blocks
  from. Its keys stay in the `agentRun` namespace, but it is a scope of its own, so only its own
  failures open its circuit: a failed run-lease or task-delivery command must not hide the
  snapshots, because a step that misses them re-anchors every replayed block and loses the
  provider prompt cache. Its own outage fails fast like any send-path domain. Without Redis it
  falls back to process memory; when an enabled Redis cannot be used (circuit open included) that
  fallback reports `storeFailed`, which the step trace records as `contextReplayStoreFailed`.

`client.ts` is the connection seam. `getRedisServiceClient(scope)` takes the `RedisKeys` scope a
domain reads its keys from; `RedisKeyScopeNamespace` maps every scope to the namespace that becomes
the client's key prefix under `REDIS_PREFIX`. A domain therefore names the scope it uses
(`sendPathCache`, `agentSignal`, ...) and can never write a scope's keys under another scope's
prefix. The send-path domains keep `sendPathCache`, preserving deployed cache/claim compatibility;
`agentSignal` maps to `agent-signal`. Each scope has its own circuit, so one domain's Redis
failures do not switch off another's. A circuit opens on a run of failed commands (by default 5
within 10s with no success in between; a reply error counts as an answer), not on one: a single
1s timeout is as often this process's event loop stalling as Redis being out. It stays open 5s,
then half-opens — the first success closes it, the first failure reopens it for twice as long, up
to 30s — and each open logs one `redis.circuit_open` warn line (scope, command, duration, error,
count), never key data. `RedisCircuitPolicy` in `client.ts` documents the defaults and takes
per-scope overrides. A read with a safe answer without Redis (`[]`, `0`, unknown) uses
`getRedisServiceReadClient(scope)`: the 4s patient connection, `null` while the circuit is open.
A read whose caller must not take "no Redis" for "empty" uses `getPatientRedisServiceClient(scope)`,
which reads through an open circuit. Add a separate connection only for a
transport requirement such as pub/sub or blocking commands, or for another Redis instance:
`getInternalRedisClient()` is the `CONFIG_REDIS_URL` connection, with no scope prefix; its one domain, `edgeConfig`, keeps its own cooldown. `getEngineRedisClient()` (`modules/Redis/engine.ts`) is the
`AGENT_RUNTIME_REDIS_URL` connection, to the Redis of the Go agent engine: no scope prefix either, one key
per command (it may run in cluster mode), and tuned for small commands on request paths. It is not
`getAgentRuntimeRedisClient()`, which connects to `REDIS_URL` for the previous engine. Client/provider code and its tests live in `apps/server/src/modules/Redis`.
The service composes this infrastructure through domain methods.
`cache.ts` holds the generic cache/claim policy (read-through caching, the atomic claim with its
process-local fallback) internal to this directory: it is not re-exported, so callers cannot reach
around the domain methods.
The former `src/libs/redis` directory is removed without forwarding exports.
Do not export transport primitives from the business service barrel.

Existing raw-client and client-lib consumers remain explicit migration debt in ESLint.
Move them domain by domain; runtime state requires a deployment/keyspace compatibility plan.
This foundation does not migrate existing runtime, bot or OAuth stores.

- `botDeferred`: how many times each bot message parked behind a busy topic was replayed into a
  run, one key per origin message for 30 minutes. The deferred-message replay drops a message
  past its cap; a replay parked again gets its lap back. Reads return `undefined` without Redis,
  and the replay then proceeds without the cap.

- `botWake`: channel state for passive bot waking — when the bot and its owner last spoke, the
  follow-up window, the silent-wake count (reset when the bot speaks), classifier calls per bot
  per UTC hour, and the per-channel wake scheduler state (updated under a short lock). Channel
  state is written under both the channel and a Discord thread key. Every read returns
  `undefined` without Redis; the caller waits for nothing and falls back to its existing wake.

- `inboundWebhook`: delivery replay claims (24 hours), wake debounce (10 seconds), merge windows of a
  generic webhook's threads (10 seconds, in the Redis at `AGENT_RUNTIME_REDIS_URL` when that is set, over
  `getEngineRedisClient()`, else in the main one), manual checks
  (30 seconds), maintenance/sweep slots (one minute). Claims fall back to a process-local map;
  durable signal uniqueness remains the event deduplication boundary across instances.
