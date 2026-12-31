# Gateway operation and verification

The gateway is a separate process from the execution Worker. Connect browsers and devices to gateway ingress. Only the gateway accepts Worker publish and device requests. Keep the legacy endpoints, secrets, active operations and devices on their existing deployment.

## Selecting a route

The gateway is `standalone` without the dedicated bridge pairs below, and `hybrid` with at least one of them. A pure DO route is rejected for `go-v1`. When a configured endpoint fails, the affected call fails on that route. There is no automatic switch to another engine or provider.

| Configuration             | Browser ingress | Device ingress | Worker destination |
| ------------------------- | --------------- | -------------- | ------------------ |
| Standalone                | Go              | Go if enabled  | Go                 |
| Hybrid with Agent bridge  | Agent edge      | Go if enabled  | Go                 |
| Hybrid with Device bridge | Go              | Device edge    | Go                 |
| Hybrid with both bridges  | Agent edge      | Device edge    | Go                 |

### Checking the current execution route

The Worker checks the private `GET /internal/v1/route` using its gateway service bearer during capability negotiation. This endpoint never opens a downstream socket. It reports `engine=go-v1`, `mode` (`standalone` or `hybrid`), `agentAuthority` and `deviceAuthority` (`go` or `edge`), and the corresponding `agentRouteVersion` and `deviceRouteVersion`. Disabled device ingress reports `disabled` with version zero and omits device and delegated CLI capabilities. Redirects, older endpoints lacking this contract, missing fields, unsupported modes, invalid credentials and unavailable gateways fail negotiation. A draining gateway stops advertising a route.

Keep the browser and device addresses separate from the Worker's internal gateway URL. The descriptor identifies the Go service and its configured routing, without certifying network reachability of every downstream peer. The host stores the descriptor on the accepted plan. Worker admission checks the wake version against that plan. Replacement plans must preserve the descriptor. Browser publication checks the expected agent authority and revision. Before an execution claim the Worker checks the actual device lookup result against the frozen device authority and revision. Older persisted plans without a route can use revision 1 only.

### Common configuration

| Variable                                                                  | Purpose                                                                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_RUNTIME_GATEWAY_ADDR`                                              | Private listener with every route, default `:8081`. Without a service token it has no `/internal/*`                                                                                         |
| `AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN`                                     | Private Worker bearer for publication and device requests. Not needed with a certificate                                                                                                    |
| `INTERNAL_TLS_DIR`, `INTERNAL_TLS_PORT`                                   | The [certificate](../../README.md#certificates-instead-of-tokens) of the gateway, `agent-runtime-gateway`, and the port, 8443 by default, that serves `/internal/v1/*` to services with one |
| `OIDC_SERVICE_URL`, `OIDC_SERVICE_TOKEN`                                  | The [OIDC service](../../README.md), which signs the tickets, and the gateway's own credential in its `OIDC_SERVICE_TOKENS`, where it is named `agent-runtime-gateway`                      |
| `AGENT_RUNTIME_GATEWAY_JWKS_URL`                                          | Instead of these two, without the OIDC service: the keys that LobeHub Server publishes, such as `https://lobehub.example.com/oidc/jwks`                                                     |
| `AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR`                                       | Second listener with only what clients and devices connect to, such as `:8083`. Off when empty                                                                                              |
| `AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN`                                       | Optional private management credential                                                                                                                                                      |
| `AGENT_RUNTIME_METRICS_ADDR`                                              | Listen address of `GET /metrics`, `GET /healthz` and `GET /readyz`, default `:9090`. It asks for no credentials, so keep it private                                                         |
| `AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS`                                   | Comma-separated exact HTTP(S) origins for browser traffic                                                                                                                                   |
| `AGENT_RUNTIME_GATEWAY_MAX_WINDOWS`                                       | Concurrent v2 connections, default 32,768                                                                                                                                                   |
| `AGENT_RUNTIME_GATEWAY_MAX_PUBLISHERS`                                    | Concurrent publishing operations and separate device RPC admission limit, each default 4,096                                                                                                |
| `GATEWAY_REQUEST_SECRET`                                                  | Optional. Sent as `x-lobe-gateway-secret` when a bridge connects, for a proxy or WAF there                                                                                                  |
| `AGENT_RUNTIME_AGENT_ROUTE_VERSION`, `AGENT_RUNTIME_DEVICE_ROUTE_VERSION` | Positive integers up to 2^53 − 1. Default 1, the only one that fits a bridge                                                                                                                |

The credentials for administration, device receipts and terminal grants belong to the listener with the service token. A gateway that has one of them and only a certificate does not start.

Use separate random credentials of at least 32 bytes for each purpose. Scrub URLs, query strings and authorization headers in ingress and request logs.

### Public address

Point the public ingress at `AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR` only, over TLS. It serves `/v2/ws`, `/ws`, `/agent-runtime/v1/devices/{id}/*`, `/api/exec/open` and `/agent-runtime/v1/terminals/{id}`, and answers everything else with 404: `/internal/*` with publication and administration, the health checks, and the requests that LobeHub Server sends on behalf of a user. Workers, LobeHub Server, other replicas and probes use `AGENT_RUNTIME_GATEWAY_ADDR`, which must stay private. Give LobeHub Server that address as `AGENT_RUNTIME_DEVICE_GATEWAY_INTERNAL_URL` when devices connect to this gateway.

### Tickets

Clients and devices show short-lived tickets. The OIDC service signs them for LobeHub Server, or LobeHub Server does so itself with `JWKS_KEY`. The gateway has only the public keys and cannot issue a ticket. All have the issuer `urn:lobehub:internal`, a `sub` and a `jti`. Each kind has a `purpose` and an audience of its own, and none is good for another one. [`verify/tickets.go`](../../pkg/verify/tickets.go) defines them for the service and the gateway.

| `purpose`                    | Audience                                 | Longest | Says                                                                                                         |
| ---------------------------- | ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `agent-runtime-browser`      | `urn:lobehub:agent-runtime:gateway`      | 5 min   | `view`: `owner`, `workspace` or `visitor`. With `operation_id` only this run, which the last two always have |
| `agent-runtime-device`       | `urn:lobehub:agent-runtime:device`       | 5 min   | `device_id`, `device_workspace_id`                                                                           |
| `agent-runtime-terminal`     | `urn:lobehub:agent-runtime:terminal`     | 5 min   | The device, `terminal_id`, `access` (`read` or `write`), `device_grant_revision`                             |
| `agent-runtime-terminal-rpc` | `urn:lobehub:agent-runtime:terminal-rpc` | 30 s    | The device, `body_digest`, `device_owner_id`, `device_grant_revision`                                        |
| `agent-runtime-file-version` | `urn:lobehub:agent-runtime:file-version` | 30 s    | The same                                                                                                     |

A ticket says who somebody is and how much they may see. Whether a run belongs to them, the gateway checks for every subscription. The ticket of a visitor names the visitor and one run, and not whose agent it is.

The gateway finds the key by `kid`. It loads the keys at the start, every ten minutes, and for a key it does not know, at most every 15 seconds. When they cannot be loaded, the keys it has stay good. Without any, it starts and carries what the workers publish, and turns clients and devices away with 1013 or 503, so that they try again. It refuses a bad ticket with 4401, `auth_failed` or 401. To change a key, follow [the steps for `JWKS_KEY`](../../README.md). The clock of the issuer may be up to ten seconds ahead.

One user has at most 512 windows on a gateway, those of tickets for a single run included. A window over the limit is closed with 1013, and the client connects again later.

### Publisher handoff and replay

At full capacity the gateway permits up to 16 extra sockets to present an authenticated open frame. A new operation still needs a free slot. A valid reconnect takes over its existing slot and cancels the prior writer. Failed ownership checks leave the active stream intact. Redis publishes the displaced writer's unique nonce to let another replica close it. Every write still verifies the current owner if the notification is lost.

The agent bridge opts into retirement with `retire=1` on the service WebSocket. After accepting a replacement, a supporting edge authority sends a `reject` with `code=stale_publisher`, `seq=1` and the displaced writer's original open request ID. Only that worker stream closes. Observers and other users of the service socket remain connected. The authority also records displaced instances for the operation's retention period, so a retried open cannot take back the same epoch. Older peers can ignore the query parameter. Without opt-in or if the notice is lost, the previous stream closes on a rejected write or its idle timeout.

A worker waits two seconds for a run to open and then asks again, while the edge may take up to ten. The first opening goes on, and the same worker asking again for the same run (every field of its open frame has to match) waits for that one instead of starting over. Anybody else is refused until it has ended. A worker is only told `bridge_rejected`. The log line `a worker may not publish a run` says why: `code`, the `step` (`admit` here, `connect` to the edge, or its `answer`), the `error`, and `ms` with the part before there was a connection in `connectMs`. `a run opened slowly` has the same numbers for one that took longer than a worker waits; `joined` counts how often it was asked for again.

A worker writes the events that wait one after another, up to 64 and 1 MiB, and then reads an acknowledgement for each, in order. All but the last carry `more: true`. The gateway passes them to the edge in one `batch`, together with whatever else arrived while the edge was busy: a batch takes as long as a single event. The end is always the last of a batch. The edge takes a batch as a whole or not at all and does not say which event it refused, so after a refusal, a timeout or a lost connection the worker offers a single event first and then more again. What was sent and not acknowledged is repeated byte for byte. A gateway that has the runs itself, and one from before this, takes the frames one by one and ignores `more`. A worker from before this sends one event and waits. The time limit of an acknowledgement begins with the one before it.

The standalone replay cache holds up to 128 MiB and retains tails for the latest 4,096 completed operations, subject to per-projection limits. Eviction preserves the original identities, access cutoffs, event digests, scoped watermarks and terminal state. A cursor missing unread frames receives `gap=true` and the final status so the client can fetch an authorized projection from the host. A duplicate terminal retry acknowledges the original result without broadcasting it again.

Size this instance for the ten-minute retry window after writer release. It caps operation records at 65,536 and applies backpressure to new non-terminal events at 1,048,576 accepted IDs. Both limits include compacted records. Expiration runs once a minute. Use shared Redis tails when the required retention volume exceeds these local bounds.

Run `go test -race -count=1 -run 'TestPublisherReplacement|TestCompletedHistoryPressure|TestPublisherRetirement|TestLocalAgentPeerRetires' ./internal/bridge ./internal/agentgateway` to exercise handoff and cache pressure. The optional local Redis and edge fixtures below enable replica and hybrid checks.

### Local devices

This section, and the ones on skills, file approvals and PTY below, describe devices that connect to the Go gateway itself. That is for a deployment without the Device Gateway Worker. With a Device bridge, devices only ever connect to the Worker. See [devices of the Worker](#devices-of-the-worker).

One gateway holds at most 1,024 terminals, and at most 64 of one user. A terminal counts from the moment its ticket is used, and one over the user's limit is refused with 429.

For shared Workspace terminals, set a distinct `AGENT_RUNTIME_DEVICE_GRANT_TOKEN` on the host and the active Device Gateway. The terminal ticket binds the actor and a grant revision. On attachment, the gateway resolves the current device owner using the authenticated host endpoint `POST /api/agent-runtime/v1/internal/device-grant`. Active traffic triggers another check after 15 seconds. An expired grant, a changed owner or an unavailable host closes the session. An idle terminal does not poll the host. The token is optional for personal terminals. Keep grant and receipt credentials separate from JWT and publisher keys. Each credential needs at least 32 bytes.

Set `AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN` and `AGENT_RUNTIME_HOST_URL` for the completion callback, plus `AGENT_RUNTIME_REDIS_URL` and `AGENT_RUNTIME_DEPLOYMENT_ID` for durable device state. Share that execution namespace across replicas. Redis records dispatch IDs, target and action bindings, input digests, projected outcomes and receipt status. Restrict access to the database and its backups. Session credentials and executable arguments are excluded. Registrations expire 24 hours after the dispatch deadline. Unacknowledged callbacks retain their own recovery data. A missing registration remains unconfirmed.

The device socket uses `/ws?engine=go-v1&deviceId=…` with either `userId` or `workspaceId`. The first message is JWT authentication. On one gateway at most 1,024 devices may be connecting, which is a socket without its ticket or a `sessions` request whose body is still to come. Further ones get 503 with `Retry-After`. The same number of other device and terminal requests may wait for their body, counted apart so that connecting devices cannot keep results out. One gateway holds at most 32,768 device sessions, and at most 512 on the devices of one user. A socket over either limit is closed with 1013, a `sessions` request gets 503. A connection that comes back under the same `connectionId` takes its earlier place. The native HTTP interface uses `/agent-runtime/v1/devices/{id}/sessions`, `tasks`, `heartbeat`, `progress` and `receipt`. Native task offers require a separate host claim. The gateway ends a task stream from time to time. The device then asks again with `after` set to the last task it received, which confirms the ones up to it. A reconnect gets probes for earlier uncertain actions. Terminal setup uses `POST /api/exec/open` and individual bearer credentials on `/agent-runtime/v1/terminals/{id}?role=device|client|reader`. Writers relay binary frames. A ticketed reader can request the bounded output suffix with `after`. One terminal has at most 16 readers. A further one gets 503 with `Retry-After`.

A synchronous tool reply normally returns to the waiting Worker. If cancellation, timeout or disconnection takes that Worker away, a gateway replica forwards an actual late reply to the same authenticated receipt endpoint. The gateway records completion and queues the callback atomically. Redis leases each delivery to one sender. Another replica can retry after a crash until acknowledgement or definitive rejection. In hybrid mode the Durable Object of the device's owner keeps the records and uses its alarm to retry after 30 seconds. Neither path resends a tool call. A progress marker, cancellation or timeout alone leaves the outcome unconfirmed. The host deduplicates under the original dispatch ID and retains late evidence for a stopped turn without waking it again.

### Personal device skills

The worker advertises `skill.device.v1`. Only a personal device advertising both
`skillV1` and `directoryV1` may receive an approved script. The host
binds the command to the selected device and working directory. It signs the
required archives for 120 seconds on the first claim. Do not log the task
arguments. The gateway journals a digest and dispatch identity. On an unknown
outcome, recover the original receipt and never issue a fresh command.
A shared terminal grant alone cannot authorize a private skill.

### File approvals

For `writeFile`, `editFile` and `moveFiles` the application obtains a fresh device fingerprint before showing an approval. Only authenticated `engine=go-v1` sockets declaring both `directoryV1: true` and `fileVersionV1: true` support these mutations. The host sends a signed POST to `/agent-runtime/v1/file-version` with an `agent-runtime-file-version` ticket. The one-time ticket binds the exact body, device, actor and grant with a 30-second maximum lifetime. It cannot be used on the terminal endpoint.

The only query sent to the device is `getFileVersion` with the registered root, effective directory and canonical paths. Queries exclude the write contents and edits. The request limit is 256 KiB with at most 32 move pairs and 4,096 UTF-8 bytes per path. The gateway returns only the combined fingerprint. A claimed write must carry that approved value in `__directory.resourceVersion`. The endpoint rechecks the actual files before mutation. A failed read, unsupported client or changed resource requires a fresh approval before proceeding.

### Interactive PTY from a chat

The client advertises `terminalRpc: true` on the authenticated device socket and selects one of `cli`, `cli-dev`, `desktop` or `desktop-dev` in the channel query. The directory exposes that channel as `ptyV1` only when the device and gateway both support these operations. `directoryV1: true` separately indicates support for enforcing the authorized working directory. Neither field confers permission. Missing capabilities keep the affected controls unavailable. There is no fallback to the legacy device endpoint.

Each terminal operation passes through the host's authenticated device router and current grant checks. The host sends one POST to `/agent-runtime/v1/terminal-rpc` at the configured Device Gateway, over HTTPS outside loopback. An `agent-runtime-terminal-rpc` ticket lasts at most 30 seconds and binds a unique `jti`, actor, device, workspace and the lowercase SHA-256 digest of the exact request bytes in `body_digest`. When the actor and enrolling user differ, the host includes `device_owner_id` and the current `device_grant_revision`. An exec ticket cannot invoke these methods.

Only `createTerminalSession`, `writeTerminal`, `readTerminal`, `resizeTerminal` and `closeTerminal` reach the enrolled device. The gateway consumes the nonce before sending, binds an opaque PTY ID to the current connection, actor and grant revision, and admits at most one mutation at a time per PTY. The device owns shell state and output. Read from the last confirmed cursor. A lost create or write response leaves its effect unknown. Do not automatically repeat that command. The device client controls shell lifetime after a disconnect and a replacement socket cannot use the old handle.

The terminal client must match the authenticated channel. A `cli-dev` socket uses `cli` and a `desktop-dev` socket uses `desktop`. An unavailable device or an expired routing lease returns HTTP 412. With multiple replicas, the gateway checks the current device lease before sending and again before it returns any terminal output. The second check prevents old connections from issuing new handles after ownership changes.

### Hybrid transport

Set `AGENT_RUNTIME_AGENT_BRIDGE_URL` and `AGENT_RUNTIME_AGENT_BRIDGE_TOKEN`, `AGENT_RUNTIME_DEVICE_BRIDGE_URL` and `AGENT_RUNTIME_DEVICE_BRIDGE_TOKEN`, or both pairs. Use WSS outside loopback. The configured base URL receives the private `/internal/agent-runtime/v1/ws` path. Both ends have the version of the route in their code, now 1, and refuse a peer with another one. Omit the local device receipt credential when a Device bridge owns delivery.

The v1 bridge groups requests by role, target, authorization scope and route version. Each target allows up to 32 concurrent streams and each stream has at most one unacknowledged frame. Concurrent calls to the same stream return backpressure. A stream can leave the handshake or writer queue at its own deadline. The frame limit is negotiated. The agent bridge is capped at 1 MiB per frame, with at most 4 MiB awaiting acknowledgement per socket. The device bridge is capped at 32 MiB, the largest message that a Worker can receive, with at most 64 MiB awaiting acknowledgement. A pool admits up to 4,096 targets. A stream closes when its task ends or is canceled. Its last reference starts a five-second idle timeout for a live socket. A fresh acquisition invalidates the previous timer. Rejected upgrades and unused streams retain no timer.

The handshake checks the configured role, protocol, route version and frame limits. An explicit `capabilities` list is binding. Agent peers advertise `open`, `batch`, `observe` and `revoke`. Device peers advertise `lookup`, `dispatch`, `probe` and `cancel`. A device write requires both dispatch and probe support. Earlier v1 peers without the list use their v1 defaults. An unsupported handshake fails closed. There is no production HTTP fallback.

### Devices of the Worker

A device has one connection, to the Device Gateway Worker, and both Agent engines use it. A client that was released before this engine needs no update, no other ticket and no query parameter. The bridge reaches the Durable Object that the device logged in to. `sessionEpoch` names one connection there, survives hibernation and restarts of the object, and changes when the device reconnects. The object chooses the connection the way it does for the legacy engine: a CLI before a desktop app, then the most recent one with a fresh heartbeat.

The object writes the frames that the legacy engine would write. A client that declares `mcpV1` gets the ticket of a `lobe-device-mcp` call. For any other client the object takes the ticket to the host and sends the `mcp` call that it knows. `tool_call_cancel` is sent only to a client that declares `toolCallCancelV1`. `lh connect` declares neither yet, and no server hands out these tickets: LobeHub Server makes the MCP calls of a device itself.

A refused dispatch, probe or cancellation keeps the code of the Worker as its reason: `invalid_request`, `stale_route`, `stale_session`, `unknown_dispatch`, `conflict`, `unavailable` or `unsupported`. After `stale_session` the call was not sent, and the runner looks the device up again. A call or result that does not fit the frame limit fails with `too_large`. Probes and cancellations may leave out the session epoch. A probe may carry `waitMs`, the time that the peer may wait for a result before it answers. A peer that does not know the field answers at once, and the runner then asks again after 250 ms to 2 s, as it does when more than 16 streams to the same target are in use. PTY, skills and file fingerprints of the sections above are not available through the bridge.

The publisher's opening acknowledgement includes optional `ownerViewSeq` and `publicViewSeq` from the same atomic operation that fences the previous writer. `Publisher.ViewCursors()` exposes that immutable snapshot to the Worker. The public cursor belongs to the workspace projection on owner turns or to the viewer on shared turns. A visitor cannot receive an owner cursor. A new epoch or an older peer without these fields returns zero. These are view watermarks, independent of browser replay IDs.

Stable event identities support replay after a lost transport acknowledgement. A device dispatch with a lost acknowledgement is probed using its original dispatch ID. Probes and cancellation carry only identifiers, session epoch and route version. They exclude executable arguments and delegated prompts. Authentication failures and protocol rejections stop the request. After a disconnect without pending work the pool does not redial. A bridge acknowledgement alone grants no authority to commit a turn, bill a user or repeat an external write.

A successor created by a later approval may include `historyRev` and `originActionId` in the owner's `op_lifecycle.meta`. Both must be present with a topic, a positive safe integer revision and a valid stable action ID. The gateway treats the pair as part of this operation's immutable identity. The hint can reach an owner window even when the previous operation has no subscribers. It grants no read access. On a missed notice the application can resolve the successor through the original turn at the host.

### Multiple replicas

Configure `AGENT_RUNTIME_GATEWAY_REDIS_URL` and `AGENT_RUNTIME_DEPLOYMENT_ID` on all members. Use `rediss://` outside loopback. Provide Redis capacity for the retained tails and publisher identity sets. The instance may be shared: all keys and channels start with `agent:gateway:`, and those of the execution store with `agent:exec:`. No program but the agent engine may use the prefix `agent:`. An account of its own ensures it. Avoid independent eviction of the identity records. A local gateway without Redis uses an in-process replay cache. Its restart requires a host view repair.

Each operation uses one Redis hash slot. The publisher atomically fences previous writers, deduplicates event IDs and updates the authorized tail. Each projection retains up to 1,024 events or 2 MiB, plus terminal markers. The active TTL is 25 minutes. Writer release shortens the operation identity lifetime to 10 minutes. Each ingress follows its own cursor. Pub/Sub carries operation hints. A three-second reconciliation pass covers currently subscribed operations when notifications are lost. The gateway reports a gap when the retained suffix cannot cover a cursor. Only the host provides canonical history.

For local devices with replicas, set `AGENT_RUNTIME_GATEWAY_INSTANCE_ID`, a separate `AGENT_RUNTIME_GATEWAY_PEER_TOKEN` and an identical `AGENT_RUNTIME_GATEWAY_PEERS` JSON object on every node. Map stable instance IDs to direct internal HTTPS origins, for example `{"gw-a":"https://gw-a.internal","gw-b":"https://gw-b.internal"}`. Loopback HTTP is accepted for tests. Keep this network private. Membership and deployment identity are checked on peer requests. Redis stores short-lived routing metadata with hashed target or session keys. It contains no raw device ticket or executable argument. Sessions renew a 120-second lease. A missing route requires a new session.

The shared execution Redis assigns increasing session epochs and registers each action before delivery. A replica checks the durable session and route version before writing. Discovery loss can invalidate a route, while earlier dispatch evidence remains available to probes. The execution database and the optional gateway replay store serve independent purposes. Keep the durable endpoint stable when changing the replica set.

## Cutover and drain

Advance the device route version when switching authorities, including when rolling back to an earlier binary. Redis remembers the highest admitted route version for each device, scoped to its account and workspace. A reconnect on an older ingress cannot replace an upgraded session, even after loss of the discovery entry. A stale ingress also refuses new terminal opens. Existing receipt bindings stay readable by their original IDs.

1. Bring up the new gateway and verify `/healthz` and `/readyz`. Check the configured bridge role and route version using a synthetic operation. Keep the legacy ingress untouched.
2. Pin new operations to their selected version. Send lookups and dispatches through the same route. Preserve the previous endpoint and dispatch records for earlier probes and callbacks. Before moving an active device, retire its old dispatch authority and confirm that the new session epoch is current.
3. On SIGTERM or interrupt, readiness fails at once, and the process takes connections and sends as before for 15 seconds, as [every service does](../../README.md#how-a-service-stops). Then it refuses new ones and gives active publishers and pending device actions up to 25 seconds. It disconnects a device as soon as nothing is under way with it and it has no terminal, because no call could reach the device here. At the end it closes what is left. Devices, browsers and workers connect again by themselves and find another replica; a worker repeats the events that were not confirmed. Closing an idle browser does not stop a task. Preserve any unresolved action for reconciliation by the original dispatch ID.
4. During rollback keep earlier receipt mappings reachable. A read-only `Probe` carries the original user, workspace, device, operation, action, tool call, dispatch, session epoch and route version. It can read the original records after a version change. A new route with a different store must reach the previous endpoint for outstanding probes. No executable arguments are required. A missing or mismatched registration stays unconfirmed. Never retry an uncertain write on another route. Treat unavailable history or lagging projections as a signal to fetch an authorized host snapshot.

`POST /internal/v1/revoke` takes JSON containing `operationId` and `userId`. No service needs it today, so the access table in [`internal.go`](internal.go) lets nobody call it; one that should gets a line there first. The cutoff fences old tickets. A shared owner window keeps unrelated subscriptions. Operation-scoped sockets close. A refreshed ticket must pass the host's current authorization check.

## Local verification

Use synthetic fixtures and a disposable local Redis. Run these commands in `go`. The high-connection test uses a network-isolated container and the actual Go Worker service in a separate process. It does not touch the host's ephemeral port range or change any system limits.

```sh
go test -race ./cmd/agent-runtime-gateway ./internal/agentgateway ./internal/devicegateway ./internal/bridge

(
  set -eu
  cid=$(docker run --rm -d -p 127.0.0.1::6379 redis:7-alpine redis-server --save '' --appendonly no)
  trap 'docker stop "$cid" >/dev/null' EXIT
  endpoint=$(docker port "$cid" 6379)
  GO_TEST_REDIS_URL="redis://$endpoint/0" go test -race -count=2 ./internal/agentgateway ./internal/devicegateway
)

internal/agentgateway/load.sh
internal/agentgateway/load.sh reconnect > reconnect.log 2>&1
```

### Reconnect and half-open sockets

The load script requires a Linux Docker engine on amd64 or arm64. It builds a Linux test binary, mounts only that binary in a read-only container and disables external networking. It sets a four-CPU, 4 GiB limit and a container-local open-file limit. The default `redis:7-alpine` image includes a disposable Redis server. Any `AGENT_RUNTIME_LOAD_IMAGE` override must also provide `redis-server` in the executable path. Both modes use 10,000 signed users by default. `AGENT_RUNTIME_GATEWAY_LOAD` accepts 1 through 10,000.

`idle` is the default mode and includes the HTTP and WebSocket transport comparison. Select `reconnect` separately. A small reconnect run still waits for the real 120-second device lease and 180-second browser idle timeout. Allow about four minutes. For a quick idle check and a small reconnect run, use

```sh
AGENT_RUNTIME_GATEWAY_LOAD=20 AGENT_RUNTIME_GATEWAY_LOAD_CYCLE=50ms internal/agentgateway/load.sh idle
AGENT_RUNTIME_GATEWAY_LOAD=1 internal/agentgateway/load.sh reconnect
```

The reconnect test opens a browser with one pending subscription and one device per user. It rotates loopback listeners on the same gateway to avoid exhausting the namespace's ephemeral ports. During each of three rounds the Worker runs four separate turns. Half of the client pairs disconnect abruptly, the rest open replacements first, then all restore their subscription and exchange heartbeats. The test checks the admission, model and commit totals, waits for the four dedicated publishing connections to close and observes HTTP pool expiry independently.

After the third round, one tenth of the users (at least one) stop all traffic without closing TCP. The other users continue heartbeats. The test samples on both sides of each expiry boundary, reads the server-initiated disconnects before replacing the silent clients, then explicitly disconnects everyone. It checks the remaining browser slots, subscriptions, device sessions, Worker jobs, outbound pools, file descriptors and goroutines. Completed operations may still have bounded replay records. The test checks the Redis connection budget separately and subtracts the measured pool size from the open-file count when comparing against cold startup.

Each `reconnect` sample contains a JSON object in the verbose test log. `phase` identifies the stage and `elapsed_ms` is relative to the initial measurement. `gateway` counts users, sockets, subscriptions, publishers and pending work. `gateway_and_clients` measures the combined driver and gateway process. `worker` measures the child process and includes peer-side request counts. `worker_pool` counts the idle and newly opened HTTP connections seen by the two synthetic services. To collect JSON Lines from a saved log, run

```sh
awk '/load_reconnect_test.go:[0-9]+: \{/ { sub(/^[^{]*/, ""); print }' reconnect.log
```

### Replica and edge fixtures

When both trusted edge fixture checkouts are installed locally, set `AGENT_RUNTIME_GATEWAY_FIXTURES` to their absolute parent directory and run `go test -race -count=1 -run 'Test(Local(GatewayPeers|GatewayPeerRolloutAndRollback|PeerRevoke|IndependentGatewayRoles)|PublisherCursors)$' ./internal/agentgateway`. Set `GO_TEST_REDIS_URL` as above to include cross-replica cursor recovery. The tests start local fixture processes with temporary configuration, synthetic keys and local bindings only. They cover both edge roles together and each in isolation, including revocation and scoped observation. No production routes or credentials are required.

`TestLocalGatewayPeerRolloutAndRollback` restarts both local edge processes and the Go gateway across revisions 1 → 2 → 1, keeping only the local Durable Object stores. It verifies that the second revision cannot claim the old stream or redeliver a pending action. With the receipt callback deliberately unavailable, the device receives a retry acknowledgement while the completed result remains probeable under its original binding. The rollback replays the original stream without incrementing an event ID twice. In the Redis suite, `TestReplicaSharedTerminalExpiresAtActorBoundary` expires the cached actor grant and verifies all three relay roles disconnect while device heartbeats continue.

The admin bearer enables `/internal/v1/admin/stats`, `operations`, per-operation `events` and observer `ticket`, plus `devices` for local device ingress. Compare the task counters `active_publish_streams`, `active_rpc`, `device_pending` and `bridge_streams` with the independent window and device counts. Compare `bridge_connections`, `bridge_idle`, `bridge_pending` and `bridge_bytes` before and after idle expiry. `tail_repairs` and `dropped_notices` track reconciliation. These metrics contain no operation or device labels.

`stats` identifies `agentAuthority` (local, cluster or edge) and `deviceAuthority` (local, replica, edge or disabled). Connections, subscriptions, devices and resource counters describe the responding replica. With shared tails, both JSON and Prometheus read `running` and `retained` from the latest 4,096 indexed operations with surviving cache entries. These gauges repeat across members. Use the maximum across replicas for this bounded view. Use the host's durable state for authoritative turn counts.

On the port for metrics, bridge totals use the `agent_runtime_gateway_bridge_` prefix. The corresponding `agent_runtime_gateway_peer_` metrics have a single `role` label for each configured edge. Frame and window capacity are sums of negotiated limits on live sockets. The byte counters include serialized application envelopes only. The frame counters exclude handshake and control frames. `acknowledged_total` counts successful logical calls. `dials_failed_total` counts connections that did not open, `broken_total` those that were lost in use, and `peer_up` is 0 after a failed one until another opens: bridges connect on demand, so no connection is no outage. The log lines `a bridge cannot connect` (with a `reason`) and `a bridge connects again` say when that changes. `rejected_total` counts local backpressure and `declined_total` counts unsupported operations or explicit peer rejections. Idle milliseconds accumulate when a socket is reused, closed or expires.

Edge sessions cannot be enumerated by the Go proxy. For a known operation, DC first resolves the owner at the host. Go asks the agent authority via the scoped `observe` bridge request and returns a five-minute observer ticket for that operation only. Set the browser gateway to the edge ingress in this configuration. Observer tickets are not from the OIDC service: Go signs them with HS256, issuer `urn:lobehub:agent-runtime` and audience `urn:lobehub:agent-runtime:gateway:observer`, using `AGENT_RUNTIME_AGENT_BRIDGE_TOKEN`, which only it and the edge have. A standalone gateway uses its admin token. It checks ownership again at connection and subscription, excludes visitor sessions and never joins the user's hub. Keep the DC admin token solely on the Go side.

To exercise PTY creation and capability discovery on a gateway that devices connect to directly, run `go test -race -count=1 -run TestDirectoryAndTerminalTransports ./internal/agentgateway`. The local fixture signs synthetic requests and uses a scripted device. It does not start a shell.

`TestWorker` in `internal/agentruntime/devicetool` connects the device tool runner through the Go gateway to the real Device Gateway Worker. The device is a client that declares nothing. The test compares the frames of both engines for files, commands and MCP, and covers late results, a stop, a CLI beside a desktop app, reconnects, a restart of the Worker and files of 27 MiB. It needs `AGENT_RUNTIME_GATEWAY_FIXTURES` and `GO_TEST_REDIS_URL`. Node must be on the path itself: the Worker runs with another home directory, where version managers find no configuration.

```sh
go test -count=1 -v -run 'TestWorker$' ./internal/agentruntime/devicetool
```

With `LOBEHUB_CHECKOUT` set to a trusted application checkout with dependencies installed, `AGENT_RUNTIME_GATEWAY_FIXTURES` and Bun on the path, run

```sh
go test -race -count=1 -v -run 'TestProductMCPCancellation|TestLocalGatewayPeers' ./internal/agentgateway
```

`TestProductMCPCancellation` starts the application CLI handlers and Device Gateway client with a temporary home. A loopback host issues synthetic one-use grants. A second handler counts calls and watches the HTTP stream at the MCP endpoint. Each gateway path must cancel the matching parked call, release a second call on device loss, complete a new call after reconnect and cancel a fourth before its first progress response. An incorrect operation, action, tool, session or Workspace must leave that last call running. The CLI must exit within two seconds of verification. On the Worker it ends itself, as `lh connect` does, because the Worker never answers the close frame of a device. These tests measure transport cancellation. A tool's external effects can remain unknown until the host receives a verified result.

`TestLocalGatewayPeers` requires only `AGENT_RUNTIME_GATEWAY_FIXTURES`. It waits for reciprocal close frames on the owner, Workspace and both service connections. Without the fixture directories, only the standalone MCP case runs when `LOBEHUB_CHECKOUT` is set.

### Local idle results

A local Linux arm64 run used a four-CPU, 4 GiB container and Redis 7 with
AOF. A child process hosted the Go Worker with a single HTTP listener and
a bounded Redis client. The parent hosted the gateway, synthetic browser
and device connections and two Connect servers for the host and model.
At each nonzero level the clients crossed two idle 30-second heartbeat
intervals and a third interval with four concurrent turns. Each turn
received 25 model deltas and a terminal model frame. Including the transport
comparison and the final idle timeout, the run took 197.24 seconds.

| Windows | Devices | Worker FDs idle / active / just committed | Worker goroutines idle / active / just committed | Worker heap bytes just committed | Active turns / journal jobs / dedicated streams after commit |
| ------: | ------: | ----------------------------------------: | -----------------------------------------------: | -------------------------------: | -----------------------------------------------------------: |
|       0 |       0 |                               9 / 22 / 16 |                                     10 / 34 / 18 |                        1,584,128 |                                                    0 / 0 / 0 |
|   1,000 |   1,000 |                              12 / 20 / 16 |                                     10 / 30 / 18 |                        1,593,072 |                                                    0 / 0 / 0 |
|  10,000 |  10,000 |                              12 / 20 / 16 |                                     10 / 30 / 18 |                        1,593,552 |                                                    0 / 0 / 0 |

All twelve turns had one acquire, model call and commit. No idle user
triggered a request. The gateway observed four dedicated publish sockets
during each active interval and zero after each release. The last HTTP
connections closed 14.972 seconds after final release. The Worker then
had 12 FDs, 10 goroutines, 1,553,304 heap bytes and no outstanding jobs.
Its Redis client held five connections, including the Pub/Sub listener,
compared to two on cold startup. Redis pipelines share the main pool.
The count of all other descriptors returned to seven.

This measures the Go Worker service on its single-model execution path. The two synthetic servers exclude production TypeScript execution, database leases, external providers and Cloudflare billing. Separate tests cover lost notifications, stale publishers, scoped replay, device takeover, late receipts, read-only probes and terminal cleanup.

### Local reconnect results

An isolated Linux arm64 run with the same four-CPU, 4 GiB limits and
`AGENT_RUNTIME_LOAD_IMAGE=redis:7-alpine` took 241.99 seconds for 10,000 user pairs.
Each of three full reconnects kept four turns active. The dedicated publisher
count returned to zero after each batch. HTTP connections expired within
15.3 seconds of release. The host observed 12 acquires, 12 model calls and
12 commits, with no Worker retries.

| Sample                                         | Browsers and subscriptions | Devices | Gateway and clients FDs / goroutines | Worker FDs / goroutines |
| ---------------------------------------------- | -------------------------: | ------: | -----------------------------------: | ----------------------: |
| Cold                                           |                          0 |       0 |                              21 / 16 |                  9 / 10 |
| Idle after round 3                             |                     10,000 |  10,000 |                      40,024 / 30,016 |                 12 / 10 |
| 130 seconds without heartbeats for 1,000 pairs |                     10,000 |   9,000 |                      39,024 / 29,016 |                 12 / 10 |
| 190 seconds without heartbeats                 |                      9,000 |   9,000 |                      38,024 / 27,016 |                 12 / 10 |
| All clients rejoined                           |                     10,000 |  10,000 |                      40,024 / 30,016 |                 12 / 10 |
| Disconnected                                   |                          0 |       0 |                              24 / 16 |                 12 / 10 |

All 2,000 silent sockets observed a remote disconnect before rejoining. The final sample had 12 bounded replay records and zero running operations. This measures connection lifetime with synthetic peers on loopback. Production capacity depends on traffic, infrastructure and network behavior.

### Transport comparison inside the isolated container

The default `idle` mode runs the production Worker publisher and forwarding loop twice. It sends 100 interleaved single-event batches per target to two synthetic operation targets. Each event contains 256 bytes of text. The coalescing interval and observer count are both zero. Each hop handles 200 batches plus two opens and two terminal frames, each with a reply. Both variants delivered 109,262 bytes of serialized gateway request envelopes in order. The HTTP keep-alive implementation exists only in the test. For a shorter run, set `AGENT_RUNTIME_GATEWAY_LOAD=1 AGENT_RUNTIME_GATEWAY_LOAD_CYCLE=50ms` when invoking the script.

| Measured path                      | Requests | WS upgrades | TCP connections | TCP payload bytes, both ways | Cold open µs | First batch µs | Batch p50 / p95 µs | Terminal µs | Mean idle until peer close µs |
| ---------------------------------- | -------: | ----------: | --------------: | ---------------------------: | -----------: | -------------: | -----------------: | ----------: | ----------------------------: |
| Worker to gateway, HTTP downstream |        2 |           2 |               2 |                       89,160 |        2,228 |             94 |            36 / 62 |          74 |                             5 |
| Gateway to HTTP receiver           |      204 |           0 |               1 |                      211,046 |          155 |             39 |            23 / 41 |          48 |                       101,060 |
| Worker to gateway, WS downstream   |        2 |           2 |               2 |                       89,160 |          627 |             59 |            44 / 75 |          50 |                             6 |
| Gateway to WS receiver             |        2 |           2 |               2 |                      129,386 |          374 |             32 |            24 / 42 |          22 |                       100,355 |

The Worker measures round trips through the downstream acknowledgement. The gateway measures its own nested exchange. Open, first and terminal values use the slower of the two targets. The HTTP connection served both targets serially at the same origin. Each WS peer reused its original upgrade for 100 batches and the terminal frame. Neither mode needed a reconnect. The receiver observed all TCP closes, including the two WS sockets after a test-only 100 ms idle limit.

The comparison uses loopback and a synthetic receiver. It includes upgrade headers, HTTP headers, WebSocket framing and replies. It excludes TLS, network routing, Durable Object storage, contention, actual Cloudflare request counts and billable duration. These figures cannot establish Cloudflare cost or deployment latency.
