# Gateway-mode Claude Code bench

`bun run bench:cc-gateway --agent <agentId>` drives a gateway-mode Claude Code
agent the way the Web app does and reports how long each step of a turn takes.
Metric definitions and budgets live in `metrics.ts` and `budgets.ts`.

Against a deployed server the bench needs nothing but a signed-in CLI and a
connected device. The extras below need the device on the bench's machine.

## Required: the agent gateway of the server under test

The bench dials the agent gateway with a token the server signs. Without
`AGENT_GATEWAY_URL` (or `agentGatewayUrl` in the CLI settings) it falls back to
the official gateway, which cannot verify a local server's token, so a local run
would send that token to production for nothing. `BenchSession.open` therefore
compares the gateway it would dial with the one the server advertises
(`serverConfig.agentGatewayUrl`) and refuses on a mismatch:

```sh
export LOBEHUB_SERVER=http://localhost:3010     # the local app
export AGENT_GATEWAY_URL=http://localhost:8929  # its agent gateway
```

## Optional: Claude Code's own timestamps (`ccShim/`)

`ccShim/claude` stands in for `claude` on the device. For stream-json runs it
starts the real binary through `traceClaude.mjs`, which passes stdio through
and writes every stdout line with its receive time to
`$LOBEHUB_BENCH_CC_TRACE_DIR/<operationId>.jsonl` (default
`<os tmpdir>/lobehub-bench-cc-trace`). Start the device with the shim first on
its `PATH`:

```sh
PATH="$PWD/scripts/bench/ccGatewayLatency/ccShim:$PATH" lh connect
```

The bench then adds the `cc*` segments (spawn, boot, model time, pipeline time)
to each turn, read from the same directory (`--cc-trace-dir` to override). A
turn without a trace prints `(cc trace unavailable)` and keeps its other
metrics. The wrapper adds Node's start-up (about 40 ms) to `ccSpawnAt`, so compare
runs that both used it. If the agent's command is customized, point it at the
shim instead; set `LOBEHUB_BENCH_REAL_CLAUDE` when the real `claude` is not on
`PATH`.

## Optional: the `long` scenario

`--scenarios long` asks for an essay of about 15 KB and checks what carrying it costs:

- **Ingest requests.** Run the device through the logging proxy and pass its
  log:

  ```sh
  bun scripts/bench/ccGatewayLatency/ingestProxy.ts --listen 3399 \
    --target http://localhost:3010 --out /tmp/cc-bench/ingest.jsonl
  LOBEHUB_SERVER=http://127.0.0.1:3399 PATH="…/ccShim:$PATH" lh connect
  bun run bench:cc-gateway --agent <agentId> --scenarios long --ingest-log /tmp/cc-bench/ingest.jsonl
  ```

  The proxy logs sizes and snapshot counts only, never bodies or headers.

- **Trace log size.** With `LOBEHUB_BENCH_TRACE_REDIS_URL` set to the local
  runtime's Redis (and agent tracing enabled on the server), the bench polls the
  run's `agentTrace:hetero_log` list and reports its peak before finish deletes
  it. `--trace-redis-prefix` matches the server's key prefix (`lobechat`).

- **Text.** The stored assistant text and the text rebuilt from the stream must
  both equal Claude Code's output (from the shim).

The budget (`LONG_ANSWER_BUDGET` in `longAnswer.ts`) caps the largest request
and the whole-snapshot bytes per answer byte. Total request bytes are reported
but not gated: they follow the ack speed.
