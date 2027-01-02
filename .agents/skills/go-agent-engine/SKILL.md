---
name: go-agent-engine
description: 'Keep the Go agent engine (`go/internal/agentruntime` and `go/pkg`) and the TypeScript one the same. Use before changing how a server-side agent run builds model requests, reads answers, calls tools, asks for approval, retries, compresses, stops or recovers, in either language, and when `Go Follows TypeScript` or a comparison of the two engines fails.'
---

# Two agent engines

A server-side run is carried out by the TypeScript engine or by the Go one, and users must get the same from both. `AGENTS.md` has the policy: change both in one pull request. This skill tells how.

The Go engine is not a translation file by file. Where bytes or decisions matter it was ported closely, oddities included. How a run is stored, scheduled and recovered was designed anew. So look for the **behavior** in Go, not for a file of the same name.

## 1. Does Go need the change?

| The change is about                                                                                                     | Go                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| What a model request holds, how an answer or an error is read, what a call costs                                        | Same change                                                                                               |
| What happens next in a run: approval, limits, retry, compression, queued messages, stop, recovery                       | Same change                                                                                               |
| Which tools and texts the model is offered after the first request, or the result text of a device tool                 | Same change                                                                                               |
| A model card, a long context text, an error code or pattern, the security blacklist                                     | Run `go/scripts/export-data.sh`, commit what it writes. New logic around the data still needs Go code     |
| A **new input** that LobeHub Server collects before a run (a setting, a list, a context text)                           | Hand it over in `apps/server/src/services/goAgentRuntime/start`, and use it in Go                         |
| How a tool on the server works; what happens after a run ended (`CompletionLifecycle`); admission in `services/aiAgent` | Nothing. Both engines call this code. Check that it does not rely on state only the TypeScript engine has |
| The browser's own runs, external CLI agents, graph agents, group orchestration                                          | Nothing. Go does not run them                                                                             |
| Only types, logs, comments, or moved code                                                                               | Nothing                                                                                                   |

When Go needs nothing, write the reason in the pull request description: `- Go engine: <reason>`.

The `Go Follows TypeScript` check only sees that some file of the engine in Go changed. Passing it does not show that the engines agree.

## 2. Find the place in Go

Start from the TypeScript you changed:

```bash
rg -n "toolErrorStreak" go/internal go/pkg go/scripts                 # The recorders load the TypeScript they cover by path
rg -n "Port of .*<file>" go/internal go/pkg --type go      # Many ported files name their origin
rg -nF "Calling it again the same way" go/internal go/pkg go/scripts  # Texts for the model, error codes and keys are the same
```

A hit in `go/scripts` tells which recorder covers the code. When there is none, no comparison covers it, and step 4 needs a new case.

[The map](references/map.md) lists the counterparts by behavior.

## 3. Make the change

Put it in the layer that owns it:

| Package                                                             | Owns                                                              | Must not                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------- |
| `pkg/agentruntime`                                                  | Decisions, as functions of plain data                             | Do I/O, read the clock, change its input     |
| `pkg/contextengine`, `pkg/conversationflow`                         | The messages of a request; the conversation while a turn runs     | Do I/O. Facts and time are inputs            |
| `pkg/modelruntime`                                                  | One model call as an exact HTTP request, and reading its response | Do I/O                                       |
| `internal/agentruntime/engine`                                      | The course of a turn. It asks the packages above                  | Hold a rule that `agentruntime` could answer |
| `modelclient`, `devicetool`, `store`, `tracing`, `stream` beside it | The outside world, behind the interfaces of `engine`              | Decide how a run goes on                     |

The replay runs the real `engine` with recorded implementations of those interfaces. New I/O therefore goes through one of them, and time and new ids come from the turn (`t.Now`, `t.NewID`).

**JavaScript semantics.** Requests are compared byte by byte, and a changed byte also loses the vendor's prompt cache. Use `pkg/js` for everything that comes from or ends up in JSON:

- `js.Object` keeps the order of properties. A Go `map` does not. `With` and `Clone` instead of changing an input.
- `js.Undefined` (left out of JSON) is not `nil` (`null`). `??` is `js.Coalesce`, `||` is `js.Or`, a condition is `js.Truthy`.
- `.length` and `.slice` count UTF-16 units: `js.Units`, `js.Slice`, `js.Head`. Not `len`, not runes.
- Numbers are `float64`. Print them with `js.String` or `js.Stringify`, round with `js.Round`, and use `js.Fixed` for `toFixed`.
- `trim`, `replaceAll` (`$&` in the new text), dates and regular expressions differ too: `js.Trim`, `js.ReplaceAll`, `js.ParseDate`, `js.MustRegexp`.
- Copy a strange result instead of repairing it. When TypeScript is wrong, fix it there and in Go together.

**Durability**, when `engine` changes:

- Redis holds the state of a running turn. Commit a model call or a tool call **before** it starts (`t.commit`), and its result as soon as it is there (`t.save`). Another worker continues from exactly that.
- `t.save` writes to Redis first and then to PostgreSQL. Queue changes of messages and usage with `t.write` instead of calling `Store` directly, or a crash between the two loses or repeats them.
- During a deployment, a turn can move between workers of the old and the new version. A new field of the stored state needs a meaning when it is absent, and an existing one keeps its meaning.
- Nothing in Redis outlives the turn. New keys belong in `internal/redisdb`.

**Interfaces.** The protocol is in `proto/lobehub/agentruntime/v1`. Only add fields. After changing it, an SQL query or a table in Drizzle, run `bun run go:generate`. Its account may read and write the rows of every table, see `go/internal/agentruntime/store/grants.sql`. An installation can be behind with these rights, so what a turn cannot do without one has to say so in the log. Go never migrates the database.

## 4. Compare the engines

Unit tests of both sides can pass while the engines differ. The proof is a recording of the TypeScript engine that the Go tests repeat. Run the smallest one that covers the change (in `go/`, dependencies installed, Node 26.13.1, Go tests with `-tags nodynamic -count=1`):

| Changed                                   | Record again                                                             | Then `go test`                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| A decision                                | `RULE_AREAS="replies" scripts/record-rules.sh`                           | `./pkg/agentruntime`                                                               |
| Context, history, placeholders            | `scripts/record-contexts.sh`                                             | `./pkg/contextengine`                                                              |
| A vendor's request or response            | `PARITY_APIS="anthropic" REPLY_SETS="messages" scripts/record-parity.sh` | `./internal/parity/request ./pkg/modelruntime ./internal/agentruntime/modelclient` |
| The course of a turn, or several of these | `REDIS_URL=… scripts/record-turns.sh /tmp/turns 1 0 [scenario]`          | `AGENT_RUNTIME_TURNS_DIR=/tmp/turns … -run TurnsMatch ./internal/parity/replay`    |

The names of areas, vendors and scenarios are in the scripts. The first three write into `testdata`: commit that. `REDIS_URL` has to be a Redis that may be overwritten.

**A change of what a request looks like is recorded in three places.** Commit all of them, or CI fails: `compare.sh` only writes the first, and repeats the turns it has just recorded instead of the committed ones.

1. `internal/parity/request/testdata`: `record-parity.sh`, as in the table. `rg -l <a text of the request> internal/parity/request/testdata` names the sets for `PARITY_APIS`; a vendor's format is also used by `gateways`, `pages`, `binding` and others.

2. `internal/parity/replay/testdata`, whole turns. It takes about five minutes:

   ```bash
   for set in "1 0" "520 40" "603 40" "700 40"; do REDIS_URL=… sh -c "scripts/record-turns.sh /tmp/committed $set"; done
   for file in /tmp/committed/*.turns.jsonl; do zstd -f -19 --long=25 "$file" -o "internal/parity/replay/testdata/$(basename "$file").zst"; done
   cp /tmp/committed/blobs/* internal/parity/replay/testdata/blobs/
   ```

3. `apps/server/src/modules/AgentRuntime/__tests__/bothEngines`, in the root of the repository: `UPDATE_ENGINE_CASES=1 bunx vitest run --project server apps/server/src/modules/AgentRuntime/__tests__/bothEngines`, then format the files with Prettier.

Then run what CI runs, without `AGENT_RUNTIME_TURNS_DIR`: `go test -tags nodynamic ./cmd/... ./internal/... ./pkg/...`.

These are **not** part of `compare.sh`. Run them yourself; the usage is at the top of each file:

| Changed                                                   | Recorder in `scripts`                              | Then `go test`                       |
| --------------------------------------------------------- | -------------------------------------------------- | ------------------------------------ |
| Device tools, their results and their restrictions        | `record-device.mts`                                | `./internal/agentruntime/devicetool` |
| How stored rows become a conversation, messages in memory | `record-transcript.cts`, `record-memory.mts`       | `./pkg/conversationflow`             |
| What a summary replaces                                   | `record-summaries.cts`                             | `./pkg/conversationflow`             |
| Tool settings and permissions, usage of a topic           | `record-tool-checks.mts`, `record-topic-usage.mts` | `./internal/agentruntime/store`      |
| A helper of `pkg/js`                                      | `record-js.mts`                                    | `./pkg/js`                           |

Then:

1. **Record before you change Go, and see the Go test fail.** If it passes, the recording does not reach your change: a recorder only knows the inputs it makes up. Add the new field, value or scenario to it (`context-cases.mts`, `generate-calls.mts`, `rules/record-*.cts`, `turns/`), record again, and see it fail.
2. Change Go until it passes.
3. Look at the diff of the recordings, as far as it is text. A change you did not intend is a regression in TypeScript.
4. Never edit a recording, and never loosen a comparison. When the engines differ, decide which one is wrong.
5. Before the pull request, run the full `go/scripts/compare.sh` when a request, the reading of an answer or the course of a turn changed. [`go/internal/parity/README.md`](../../../go/internal/parity/README.md) has the commands, the known limits, and the tests that run both engines with real processes.

`sealed` values in `upstream.jsonl`, and `mark` and `trace` in `contexts.jsonl.gz`, are random and change with every recording. Leave such a file out of the commit when nothing else in it changed. `compare.sh` also exits with 1 as long as your change of Go is not committed; the lines of `go test` above that message have the result.

Which sources a turn may still read, and which documents a long snapshot need not name, has cases of its own, answered by LobeHub Server and repeated in Go against a real database: `UPDATE_ENGINE_CASES=1 bunx vitest run --project server apps/server/src/services/contextReplay/bothEngines`, then `./internal/agentruntime/store`. A new kind of source needs a rule on both sides one release before anything records it, see `CONTRACT.md` of `services/goAgentRuntime/host`.

CI does not record anything. It runs the Go tests with the committed recordings, and a few cases that both engines read, in `apps/server/src/modules/AgentRuntime/__tests__/bothEngines`. When one of those fails, make the change in the other engine first. Then `UPDATE_ENGINE_CASES=1` writes the new answers of the TypeScript engine. `Go Engine Comparison` also plays whole conversations on both engines with real processes, for changes of the paths it lists; `go/internal/parity/README.md` tells how to run that.

What no recording shows needs its own Go test: timing, a lost worker, signals that arrive in between, retries of the database. The tests of `internal/agentruntime/engine` have the helpers.

## 5. In the pull request

- Both engines changed, or the line `- Go engine: <reason>`.
- Exported data and new recordings are committed.
- The description says which comparison ran and that it failed before Go was changed.
- When a file listed in the map moved, or new behavior has a place of its own, update the map. A test checks that its paths exist.
