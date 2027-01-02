# Compare model requests

Commands run in `go/`.

`pkg/modelruntime` turns a model call into the upstream HTTP request and must
send the same bytes as LobeHub's TypeScript runtime. `render-request` replays
recorded calls and sends the requests to a capture service, which records them
and answers 400. It connects to no other host and uses a fake credential.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags nodynamic -trimpath -o render-request ./cmd/render-request
./render-request -capture https://127.0.0.1:8443 -ca capture-ca.pem -in calls.jsonl -out results.jsonl
```

A request for `https://api.example.com/v1/messages` arrives at
`https://<capture>/go/<op>.<seq>.<call>/api.example.com/v1/messages`. Settings
that depend on the vendor's own address still use the original one.

| Option             | Meaning                                                                             |
| ------------------ | ----------------------------------------------------------------------------------- |
| `-capture`         | Capture service, required                                                           |
| `-ca`              | PEM certificate that signs the capture service                                      |
| `-in`, `-out`      | JSONL files, standard input and output by default                                   |
| `-blobs`           | Directory with `<sha256>` files for `assets`, by default `blobs` next to the input  |
| `-catalog`         | Output of `scripts/export-model-catalog.mts`, for deployments with their own models |
| `-lobehub-version` | Version for lines without a `version` field                                         |
| `-pictures`        | `recorded` (default) or `own`, see below                                            |
| `-concurrency`     | Calls in flight, 8 by default                                                       |

Each output line has a `status`: `sent`, `refused` (LobeHub refuses the call
too), `missing` (lists the absent inputs), `unsupported` or `failed`. One call
never stops the others. The exit code is 1 when a call failed or is
unsupported, otherwise 2 when inputs are missing, otherwise 0.

Images over the size limits are encoded again. The worker repeats the numbers of
sharp 0.34.5 on x86-64, so PNG, GIF, TIFF and lossless WebP images get the same
bytes as in LobeHub. Known exceptions:

- JPEG and AVIF images, which are decoded with other rounding, and lossy WebP images that
  shrink below three quarters. Their size is mostly within a few percent.
- Color profiles that are not applied: those with tables, for gray images, for
  images of 16 bits, and in a TIFF file. The colors differ then.
- Damaged files other than PNG. Go keeps the original of some that sharp reads,
  such as a GIF with an error in its data, a JPEG of 4:4:4 without its end marker,
  and one with arithmetic coding or a rare sampling. It reads some that sharp
  refuses, such as an AVIF or a JPEG with bytes between its segments. A PNG is
  read or refused like sharp does, whatever is wrong with it.
- Images that would take more than 1.5 GiB of memory while they are read. Go
  keeps the original. sharp takes up to 16383 x 16383 pixels, and so does Go for a
  PNG that is not interlaced and for a baseline JPEG. A progressive JPEG with full
  colors reaches the limit at 107 million pixels, a lossless WebP at 230 million and
  an AVIF at 35 million.

So such calls are compared in two runs:

- `-pictures recorded` sends the bytes LobeHub sent, which the input has to name
  as `sent`. The whole request has to be the same.
- `-pictures own` ignores `sent` and encodes the images like the worker does. The
  op gets the suffix `-own` in the capture address. The result has `pictures`: `onlyDifference` says that the request differs from the one of
  the first run in nothing but the data and type of these images, otherwise
  `difference` is the first other place. For each image it lists type, size,
  bytes and `steps` of both versions. Step 0 keeps the format, 1 to 5 are the
  smaller WebP versions for an image that is still too large. When both stop at
  step 0, `sameShape` has to be true. Without `sent` the request is still sent,
  and `onlyDifference` is absent. `kept` marks an image that this process
  sends as it is, and `error` has the words: `memory` when it would take more
  than 1.5 GiB, `pixels` when it has more than sharp reads as well, and
  `unreadable` for a format or a file that Go does not read (HEIC, SVG). Count
  `memory` as a kind of its own. It is a limit that was chosen, not a mistake.
  The worker logs `a picture was not resized` with the same word as `why`.

`apiType` is one of LobeHub's channel types or,
for a user's own key, the id of the provider's runtime. Providers without a chat
runtime are `refused`.

- `route.routerId` and `route.channelId` decide whether a stored reasoning
  signature is sent back, so include them when the call had them.
- `bedrock` takes `route.options.region`, `us-east-1` by default. The rendered
  request carries a bearer token; an AWS signature is added when it is sent.
- `cloudflare` needs `route.options.baseURLOrAccountID`.
- `vertexai` needs `route.options.project`, and `location` unless it is `global`.
- `chatgpt` needs the random session id of the call as `options.sessionId`.
  `opencodecodingplan` takes `options.metadata.topicId` and `taskId` before it.
- `opencodecodingplan` chooses a protocol from what models.dev says about the
  model. `modelsDev` holds the models of that answer by id; without it the call
  is rendered as if models.dev was unreachable.
- Gemini 3 and later get a link instead of the content when a `HEAD` request
  for the file succeeds. Such an asset needs `head`: `{"mimeType": "image/png",
"bytes": 123}` with the response headers, or `null` when the request failed.

## Replay whole turns

`replay-turn` runs a recorded turn through the engine itself: the same Lua on a
Redis inside the process, with recorded answers, tool results and times. It
reports what the engine passes to the conversion, and with `-capture` it also
converts and sends every request like `render-request`.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags nodynamic -trimpath -o replay-turn ./cmd/replay-turn
./replay-turn -in cmd/replay-turn/testdata/turn.jsonl -out results.jsonl
```

It takes the options above; without `-capture` nothing is sent, and `-pictures own`
is refused. `-payloads
calls.jsonl` also writes the requests as input for `render-request`.

`-fresh` starts every turn like one whose first request LobeHub Server leaves to
the engine (`engineBuildsFirstRequest`), and marks the results with `"fresh":
true`. The first request is made from the materials with and without it. With it:

- `context.fresh` is set. To ask the host again before the first request is a
  `mismatch`, unless a decision, a message or a summary comes before it. Before
  later requests the engine does ask, and hears that nothing changed.
- When a snapshot in `snapshots` names more than 200 documents and is not marked
  `injectedSourcesOnly`, the documents that the turn could read all the time are
  dropped from its sources. `warnings` then has `long snapshots`.
- When history is left out, `warnings` has `context replay invalidated`, with the
  number of messages and the kinds of the sources.

The requests, and what the turn stores, have to be the same with and without
`-fresh`. The recordings of the tests are compared both ways. None of them has a
long snapshot or loses history, so `fresh_test.go` has turns that do.

All of this runs in a replay as in production. The engine only leaves it out when
it estimates the size of a context (`trial` in the code), which starts no turn.
Such an estimate is never fresh, and `estimate_test.go` tests it.

A recording cannot show these parts of that path. Tests do:

| Part                                                                                                            | Tests                                                                                                         |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| What LobeHub Server collects and hands over, and when it still builds the request                               | `again.integration.test.ts`, `snapshots.test.ts` and `viewable.test.ts` in `goAgentRuntime/start`, in Test CI |
| Which documents the host finds unused. Only the database of that time knows; the replay takes all it could read | `internalCalls.test.ts` in Test CI                                                                            |
| Which snapshot counts when both engines have one. The replay has all of them where the engine keeps its own     | `sources_test.go` of the engine, and `history` and `longTopic` of the comparison below                        |
| Both engines, a real worker and database                                                                        | the comparison below, in `Go Engine Comparison`                                                               |

One line of input is one turn. `cmd/replay-turn/testdata/turn.jsonl` is a small
example. Fields that are not listed are refused, and so are credentials.

| Field                                             | Required                   | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v`, `op`                                         | yes                        | `1`, and the operation; it is also the turn's ID                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `commit`, `version`, `env`, `assets`, `modelsDev` | no                         | Passed on to the conversion, as for `render-request`. `env.TOOL_NAME_MAX_LENGTH` also counts for the engine                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `start`                                           | yes                        | `StartRequest` in protobuf JSON, without credentials. Fields that end in `Json` may hold plain JSON instead of text. `context.firstMessagesJson` is not sent: the engine builds the first request from the materials, and a difference from this is a warning. See `-fresh` for a turn whose first request is left to Go. Tools that the history had activated come in `context.materialsJson.activatedStepTools`, each with `id`, `activatedAtStep`, `source` and `afterToolCallId`; without it they count as not activated. A conversation with a message that is not stored, such as the instruction to a member of a group, also has `context.materialsJson.storedMessages`: its rows as the database would give them now. Without it the replay puts them together from the messages that have an `id` |
| `snapshots`                                       | for answers in the history | Context snapshots by message ID. `null` says that there is none; an answer that is not mentioned counts as missing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `iterations`                                      | yes                        | One entry for each step that asks a model                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `toolResults`                                     | with `start.cause`         | Results of calls that the history already holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `interrupted`                                     | no                         | `true` when the recording ends before the turn did                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

An iteration:

| Field                             | Required                                                     | Content                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`                              | yes                                                          | Time at which the context was built, in milliseconds                                                                                                |
| `calls`                           | yes, unless `before` brings signals that no request followed | Requests of this step in order, each with `answer` or `error`                                                                                       |
| `assistantMessageId`              | with `calls`, unless it is a summary                         | ID of the answer. Without `calls` it is that of an answer nobody wrote, because the user stopped after a compression                                |
| `kind`                            | for a summary                                                | `summary`; `turn` and `closing` are only checked                                                                                                    |
| `step`                            | no                                                           | Compared with the engine's; a difference is a warning                                                                                               |
| `before`                          | no                                                           | Signals (`SignalRequest`) that arrived after the previous step, in order. `turnId`, `signalId` and `sentAtMs` may be left out, `steer.sentAtMs` not |
| `toolResults`                     | for calls that ran                                           | Results in the order in which the calls ended                                                                                                       |
| `contextChanges`                  | when several results of the step have it                     | The changes as the host merged them                                                                                                                 |
| `revokedSources`                  | no                                                           | Context sources that could not be read any more; none when it is absent                                                                             |
| `userMessageId`, `messageGroupId` | no                                                           | IDs of the message made from steers that this request is the first to show, and of the summary                                                      |

- `calls[].answer` needs `content`, `reasoning`, `toolCalls`, `finishReason` and
  `usage`; `null` is fine. `toolCalls` are the ones the model sent: `id`, `type`,
  `function.name`, `function.arguments`. Optional: `thinking`, `contentParts`,
  `reasoningParts`, `speed`, `grounding`, `cacheTtlSeconds`, `answerFromThinking`,
  `usageEstimated`.
- `calls[].error` is the value the model runtime threw. Without `errorType` it
  needs `name`. Only an `Error` that was thrown while the reply was read has a
  `name`. With an `answer` beside it, the reply broke off.
- `calls[].route` is the channel in the format of `render-request`, by default
  the one in `start.route` or the last `switchModel`. `calls[].sessionId` is
  passed on.
- `toolResults[]` has `toolCallId`, `messageId`, `content` and `success`, and
  optionally `pluginState`, `error`, `stop`, `metadata` and `contextChanges`, the
  changed materials by name. `toolCallId` is the one the model gave, even when a
  request had to rename a repeated one. A call that waits has `deferred` instead of a
  result, which then arrives in `before` as `toolResult` with the `dispatchId`
  `<assistantMessageId>/<number of the call, from 0>`. When the tool is asked
  again after `toolInput`, a second entry holds what it said then. A call that the engine
  answers itself, for example after a refusal, needs no `success`; its
  `content` is compared.
- Leave `lookup` and `live` out of the materials: without `-fresh` nobody answers
  `look_again` here. What a request told of the sandbox can be in `input`, or as `sandbox` in
  the materials and in `contextChanges`. So can other facts that changed without
  a call.
- Large values can be `{"blob": "<sha256>"}` for the text of a file in `-blobs`,
  or `{"blob": "<sha256>", "json": true}` for its JSON.

The output has a line with `"record": "request"` for each request, and then one
with `"record": "turn"`. Requests hold `seq`, `step`, `call`, `kind`, `messages`
and `tools`. Their `status` is `built` without a capture service, otherwise one
of `render-request`. The turn also holds what it left in the database: `rows`
are the messages it wrote or changed, with the columns of the call under
`plugin`, and `groups` the summaries. Its `status` is:

| `status`      | Meaning                                                                         |
| ------------- | ------------------------------------------------------------------------------- |
| `replayed`    | The recording was used up, exactly                                              |
| `mismatch`    | `problems` says what the engine asked for beyond the recording, or what it left |
| `missing`     | `missing` lists absent inputs. The requests before that are still reported      |
| `unsupported` | The recording holds something that cannot be replayed                           |
| `failed`      | Bad input, or an error of the command                                           |

The exit code is 1 when a turn or request is `mismatch`, `unsupported` or
`failed`, otherwise 2 when one is `missing`, otherwise 0.

The tests of `internal/parity/replay` compare turns that LobeHub's own runtime ran with
made-up models and tools: every request byte for byte, and the rows. A larger
random set is recorded and compared with

```sh
REDIS_URL=redis://127.0.0.1:6379/9 scripts/record-turns.sh /tmp/turns 101 20
AGENT_RUNTIME_TURNS_DIR=/tmp/turns go test -tags nodynamic -run TurnsMatch ./internal/parity/replay
```

for 20 conversations with the seed 101. With 0 conversations it records the list
of scenarios. The Redis only keeps the runtime's own state. The recordings in
`internal/parity/replay/testdata` are the scenarios (`1 0`) and three random sets
(`520 40`, `603 40` and `700 40`), packed with `zstd -19 --long=25`, with the
blobs they name. From seed 700 on, some turns begin with a message that is not
stored. The test reads packed and plain files.

How responses are read is compared the same way, with recorded answers instead
of a network.

After a change of the TypeScript runtime, run everything above again. CI does not
record. The recorders load the sources beside them, so install the
dependencies of LobeHub first. Use Node 26.13.1: others read a little more or
less of a broken answer of Bedrock.

```sh
REDIS_URL=redis://localhost:6379/9 \
  GO_TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres \
  scripts/compare.sh /tmp/turns
```

It also writes what is built into the services: the model catalog, the error
patterns and the fixed texts. Commit these with the new recordings.

Both engines on the same conversations, with real Go processes, are compared by
these tests of LobeHub Server. Go plays each conversation twice: LobeHub Server
builds the first request of a turn and judges what each request may still hold,
and Go does both and asks LobeHub Server nothing about it. All three have to ask
the vendor the same, byte for byte:

```sh
DATABASE_TEST_URL=postgresql://postgres:postgres@localhost:5432/postgres \
  AGENT_RUNTIME_INTEROP_REDIS_URL=redis://localhost:6379/9 TEST_SERVER_DB=1 \
  npx vitest run --maxWorkers=1 \
  apps/server/src/services/goAgentRuntime/start/{parity,flow,history,sources,switching,relay,longTopic}.integration.test.ts
```

They take about an hour. `AGENT_RUNTIME_INTEROP_SHARE=2/6` runs one of six shares,
each of which needs a database and a Redis of its own. CI runs them that way in
`go-engine-comparison.yml`. With `AGENT_RUNTIME_INTEROP_GO`, the folder `go` of
another version, the engine of that one runs with this server, as during a
deployment. For the other direction, run the tests of that version with this
folder. CI does not run
`apps/server/src/services/goAgentRuntime/turn/worker.integration.test.ts`, which
plays Go alone and starts like them.
