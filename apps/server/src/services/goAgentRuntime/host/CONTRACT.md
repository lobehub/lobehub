# HostService contract (Go -> LobeHub Server)

What `ExecuteTool` and `OnTurnEvent` expect and return, field by field. Types
live in `runtime.ts`, `reply.ts`, `question.ts` and `toolRow.ts`.

Both methods are served over HTTP/1.1 on the port for internal calls
(`INTERNAL_RPC_PORT`), to the caller named `agent-runtime` in `INTERNAL_RPC_TOKENS`, one
message up to 64 MiB in either direction. `Signal` and `AttachTrace` have no limit of their
own on this side, so Go has to read up to 64 MiB as well.

A stopping server takes new requests for 5 more seconds, then answers
`ExecuteTool` with `Unavailable`, or refuses the connection: nothing started,
send the call to another replica. It ends its
running tools, hands their results over, and exits after 59.5 minutes at the
latest (`terminationGracePeriodSeconds: 3600`).

## ExecuteToolRequest

| Field                                                                   | Rule                                                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `dispatch_id`                                                           | One per call. Child turn IDs derive from it                                                                      |
| `turn_id`, `scope`                                                      | Ownership is read from the operation row. The scope only has to agree: `NotFound` / `PermissionDenied` otherwise |
| `step_index`, `assistant_message_id`, `tool_message_id`, `tool_call_id` | Both rows must be committed before the call. Tools read them                                                     |
| `identifier`, `api_name`, `arguments_json`                              | As the model gave them, not repaired                                                                             |
| `source`                                                                | `message_plugins.type`                                                                                           |
| `manifest_json`                                                         | The definition Go stores. Empty only for a builtin tool of the catalog. It holds no connection                   |
| `deadline_ms`                                                           | Absolute Unix ms. At the deadline the tool is cancelled. 0 means none, see below                                 |
| `runtime_json`                                                          | `{"run": string, "step": ToolStepFacts}`                                                                         |
| `internal`                                                              | A question of the engine itself, see Internal calls. A call of the model never has it                            |
| `continuation`, `answer_json`                                           | Returned from a `Deferred`. Empty on a first call                                                                |

### `runtime_json`

`run` is opaque: `materials_json.toolRun`, sent by `Start` and replaceable by
`plan_update` / `materials_patch_json`. It is bound to the turn ID.

`step` (every key optional unless marked):

| Key                              | Value                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------- |
| `mode` (required)                | `batch` when the model asked for several server tools at once, else `single`  |
| `model`, `provider` (required)   | In use now, after a model switch                                              |
| `attempt`                        | 1 for the first run. Default 1                                                |
| `lost`                           | Attempts whose outcome nobody knows. They are no tries of the tool. Default 0 |
| `callIndex`                      | Calls of this very tool in this turn, including this one. Default 1           |
| `activatedToolIds`               | Tools activated since the turn started, in order                              |
| `activatedSkills`                | Skills the conversation activated so far                                      |
| `currentTodos`, `todoCallStreak` | In a batch: as the previous todo call of the batch left them                  |
| `discoveredAgentFiles`           | `{deviceId, dirs, instructionPaths, skills}`                                  |
| `device`, `deviceScope`          | `binding.device` once it is not the one the turn started with                 |
| `cost`, `usage`                  | Totals of the turn before this call, as stored on the operation               |

## Sending again

- At most one run per `(dispatch_id, step.attempt, continuation)`, over all
  replicas. Sending the same request again returns its reply, or follows the
  running call until `deadline_ms`.
- That a call started is remembered for 7 days after its deadline, its reply for
  one hour after it was made. In between, the answer is `DeadlineExceeded`.
- Always set a deadline. Without one, a request that asks again for the call of
  a lost server waits for days.
- A `Deferred` that Go never received is not signalled. Send the same request
  again to get it.

| Connect code                                                            | Meaning                                                                                                                           |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `Unavailable`                                                           | The tool did not start, or this replica cannot tell. Also a lost database or Redis. Sending the same request again is always safe |
| `DeadlineExceeded`                                                      | It started, and no reply came by `deadline_ms`. The outcome is unknown                                                            |
| `NotFound`, `PermissionDenied`, `InvalidArgument`, `FailedPrecondition` | Refused for good, nothing ran. `FailedPrecondition`: the turn has already ended                                                   |

After `Accepted` there is no Connect error from the tool itself. Every failure
is a `ToolResult` with `success=false`.

If the stream is gone when the call replies, the `ToolResult` comes as
`TurnService.Signal(tool_result)`. `signal_id` is stable for one run, and the
signal is repeated until `ACCEPTED`, `DUPLICATE`, `CONFLICT` or `TURN_ENDED`.
Go may therefore see one result twice, over a stream and as a signal.

## ToolResult

| Field                             | Content                                                                                                                                               |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content`                         | What the model reads. Already archived or cut to the length limit                                                                                     |
| `state_json`                      | The complete plugin state. Replaces what the row holds. Empty when there is none                                                                      |
| `error_json`                      | The error as stored on the row, any JSON value. `kind: "retry"` asks for another try and only appears on tries 1 and 2, which `lost` attempts are not |
| `success`, `stop`                 | As the tool returned them                                                                                                                             |
| `started_at_ms`, `finished_at_ms` | Clock of this server                                                                                                                                  |
| `materials_patch_json`            | Only sent when a call changed materials Go cannot derive itself. Also on the answer of a child                                                        |
| `messages_json`                   | What a member of the group said, see below                                                                                                            |
| `metadata_json`                   | One object, see below                                                                                                                                 |
| `grant`                           | Never set                                                                                                                                             |

`materials_patch_json` holds what the previous engine would look up again before
the next request and that a call can change: fields of `input` (null when gone),
`policy` as a whole, and `toolRun`, which the next call has to carry. What
changes without a call comes with `look_again` below.

`messages_json` comes with the end of a member that alone was asked to speak. It
is an array in the form of `input.messages` of `materials_json`: usually one
message, already grouped with its tools, with its `id`, `agentId`, `parentId`,
`createdAt` and `metadata.orchestrationRole`. The rows are in the database
already. The model reads them right after the supervisor's whole message, which
goes on growing before them, sorted by `createdAt` when there are several. Of
members asked together the content of the action tells what each one said.

`metadata_json`, only the keys that exist:

| Key                                    | Content                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `metadata`                             | Merge into `messages.metadata` of the tool row                                                    |
| `workRegistration`                     | Store as `metadata.toolWorkRegistration`. The work itself is already registered                   |
| `anchors`                              | `MemberAnchor[]`, see Deferred                                                                    |
| `resultBlocked`                        | A hook withheld the result after the run                                                          |
| `executionTime`, `deviceExecutionTime` | Milliseconds. `executionTime` is what `metadata.toolExecutionTimeMs` and usage count              |
| `attempts`                             | Runs of this request: 1, or 0 when a hook answered                                                |
| `cost`                                 | Price of the call                                                                                 |
| `aborted`                              | Settled by a stop or by the deadline. The content is the real result when the tool still gave one |

- A result with `state.type === "blocked"` was refused by a hook. Without
  `state.phase === "afterToolCall"` nothing ran.
- `state.agentFileDiscovery` is raw. Go renders it for both modes.
- A result that asks for another try passed no after-hook and was not archived.
  Either send `attempt + 1`, or store it as the final result.

## Deferred

| `reason` | Meaning                                                                    | How it goes on                                                                                              |
| -------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `child`  | Waits for one sub-agent (`child_turn_id`) or for group members (`anchors`) | This server signals the result when the children end, see below. Do not call again. No continuation         |
| `input`  | An MCP server asks the user. `request` is an `McpInputRequest`             | Call again with `continuation` and `answer_json`. At `next_check_ms` call again with an empty `answer_json` |
| `remote` | A device command reports by itself. `state` is its card                    | The report arrives from outside. At `next_check_ms` call again with `continuation`                          |

`approval` is not used. `next_check_ms` is absolute Unix ms, 0 for none. The
request that goes on carries the same `dispatch_id` and `attempt`, and a new
`deadline_ms`.

`request_json`, only the keys that exist:

| Key        | Content                                                                         |
| ---------- | ------------------------------------------------------------------------------- |
| `state`    | Merge into the plugin state of the row                                          |
| `metadata` | Merge into the metadata of the row                                              |
| `anchors`  | Tool rows to insert below the row of this call, by ID, ignoring ones that exist |
| `request`  | The question for the user                                                       |
| `held`     | `true` when the MCP server asked while its call is still open, see below        |

`held`: the previous engine waits for this answer inside the tool call. The call
then ends as any tool does, so the next model request also takes the messages
the user sent meanwhile. After every other answer, the turn goes on from the
answer alone, and its first request leaves such messages for the next one.

The question is also kept in Redis until its deadline, under `question:<dispatch_id>`
with an `id` of its own. A user lists it with `GetView` (`tool_input_required` calls
of a turn that waits have no `request`) and answers it with `Signal(tool_input)`,
`signal_id` `input:<resolution request>`.

A server on the user's device asks the same way. The device calls
`mcpElicitation.beginProducer` and `legacyRequest` on any replica, and
`deviceQuestion.ts` hands the question to the one that runs the call. Go only
sees the `held` reply.

`MemberAnchor`: `id`, `toolCallId`, `agentId?`, `state?`, `metadata?`, and
either `childTurnId` (its end fills the row) or `settled: true` with `content?`
and `error?` (the member did not start). An anchor row is a copy of the call's
row with `parent_id = tool_message_id`, its own `id`, and its own `toolCallId`
(`<tool_call_id>::m<index>`) in `message_plugins`.

### Results of children

A cancelled call stops its children, also one that was still being started. A
background child is not affected, because its call has its result. The event is
refused with an error while a child cannot be confirmed as stopped, so that Go
sends it again.

The `finished` event of a child makes this server assemble the result and send
`TurnService.Signal(tool_result)` to the parent.

| Child                       | `dispatch_id`                                                               | `signal_id`                       |
| --------------------------- | --------------------------------------------------------------------------- | --------------------------------- |
| Sub-agent, single member    | The call: `scope.parent_dispatch_id` of the child                           | `tool_result:child:<child turn>`  |
| One of several members      | `MemberAnchor.id`. Fills that row and does not go on yet                    | `tool_result:child:<child turn>`  |
| All members of the call     | The call, after every started member was accepted                           | `tool_result:group:<dispatch_id>` |
| Sub-agent in the background | No signal. The answer is stored by this server and starts a turn of its own |                                   |

- A result may arrive before the `Deferred`. Keep it. The `signal_id` tells it
  from the reply of a call that lost its stream, `tool_result:<call>`, which
  counts as a call of the turn.
- `metadata_json.mergeState: true`: merge `state_json` into the state the row
  has after `Deferred.request_json.state` was applied. Without it, replace.
- What happens after the call is answered stands in the row's own state:
  `onComplete: "finish"` ends the turn without another model request.

`answer_json` is `Record<requestKey, {action: "accept"|"decline"|"cancel",
content?}>`. `readAnswers` checks it. A bad answer ends the call with a failure,
so the user's route has to check it first.

## Internal calls

`internal: true`: the engine asks for itself. Not offered to the model. Same
envelope, no hooks. The identifier `lobehub-internal` that Go sends along gives
no rights: a connector can have that name too, and its tools run as any other.

| `api_name`                     | `arguments_json`                                                                                         | Result                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `archive_tool_result`          | `{identifier, apiName, content}` of the device tool. `tool_call_id` is its call                          | `content` is the text for the model. When the archive fails it is only cut                                                                                 |
| `save_generated_image`         | `{data, mimeType?}`, base64                                                                              | `state_json` is `{fileId, url}`                                                                                                                            |
| `upload_device_image`          | `{path, cwd?, deviceId, deviceWorkspaceId?, result}`. `result` is what the device answered to `readFile` | The `content` and `state_json` to use instead. They stay the same when the image cannot be read                                                            |
| `anchor_user_message`          | `{}`                                                                                                     | `state_json` is `{parentId}`: the message that a message of the user joining now follows, the last one of the branch the user looks at                     |
| `check_context_sources`        | `{ids: string[]}`                                                                                        | `state_json` is `{revoked: string[]}`                                                                                                                      |
| `find_deleted_sources`         | `{ids: string[]}`: libraries that `check_context_sources` just called revoked                            | `state_json` is `{deleted: string[]}`: those that were deleted, and not merely closed to the user                                                          |
| `find_held_documents`          | `{ids: string[]}`: what looks like the id of a document in tool calls and results                        | `state_json` is `{held: Record<id, bindingId[]>}`: only the documents of the agent                                                                         |
| `find_unused_document_sources` | `{ids: string[]}`: the messages of the conversation that can have a context snapshot                     | `state_json` is `{unused?: string[]}`: the `document:` sources of these snapshots that no request can have shown. Absent when there is nothing to take out |
| `sign_device_run`              | `{deviceId}`                                                                                             | `content` is `{token?, server, expiresAtMs?}`, what `lh` signs in with in a command on the device. No token for a visitor, or when none could be signed    |
| `refresh_materials`            | `{patches: object[]}`: every `materials_patch_json` that calls of one batch gave, in the order they came | `state_json` is `{materialsPatch}`, to apply after them                                                                                                    |
| `look_again`                   | See below                                                                                                | `state_json` is `{materialsPatch?}`, to apply before the request is made. Without it nothing is different                                                  |

`sign_device_run` and `anchor_user_message` are also evaluated on every request,
and their answers are not kept here. The token must not reach a row, a log or a Trace.
Nor is there a token when a private agent answers a colleague as its owner, see
`AgentModel.getRunAgentAccess`.

`check_context_sources` is evaluated on every request, also on a repeated one.
It answers `Unavailable` when it cannot tell. Then nothing may be sent to a
model. The same holds for `find_held_documents`, which Go asks before it, for
`{ids}` to include the documents whose text only a tool result has.

Go can answer `check_context_sources`, `find_deleted_sources`,
`find_held_documents` and `find_unused_document_sources` from the database
itself. `TurnContext.source_check` says so for the whole turn, as
`agentRuntimeSourceCheck` did when it was accepted:

- Absent: this server answers, and nobody else looks. So it is for every turn
  until somebody says otherwise.
- `HOST_COMPARED`: this server answers. Go looks as well, without waiting for it,
  and logs where the two differ. This server is asked about such a source once
  more, except for `find_unused_document_sources`: its answer shortens the
  snapshots it is about.
- `ENGINE`: Go answers, and asks none of the four here. It repeats a question
  that the database does not answer. When it stays without an answer, the turn
  ends with an error and nothing is sent to the model.

That includes the visitors of a shared agent, for whom `TurnScope.visitor` has
`agent_id` and `allow_read_memory`, and conversations without an agent, whose
`source_check.agent_id` is empty. An engine from before either of them asks here
instead, and so does one that gets a visitor without `agent_id` from a host from
before it. So these calls stay.

The rules are in `revokedContextSources`, `deletedContextSources`,
`heldAgentDocuments` and `narrowLegacyDocumentSources` of
`services/contextReplay`, and in `go/internal/agentruntime/store/sources.go`,
`sources_unused.go` and `go/pkg/contextengine/legacy_sources.go`. Change both
together. The cases in `services/contextReplay/bothEngines` run against both.

A kind of source without a rule counts as revoked on either side, and a request
with a revoked source is not sent. During a deployment the worker and this
server are not of the same version, in either order, and a snapshot outlives
both. So a new kind takes two releases: one in which both sides have a rule for
it, and then one that records it. Go logs a kind it has no rule for.

`find_deleted_sources` is asked after it, only for a `knowledgeBase:` source.
Nobody lost a right when a library was deleted, so the conversation stays, unless
it can hold text of the library. A host that does not know the question answers
like for an unknown call, and Go then drops the earlier conversation, as for a
source the user may no longer read.

`find_unused_document_sources` is about snapshots from when every document of the
agent was a source, without `injectedSourcesOnly`. Losing one of these documents
costs the whole history. When this server builds the first request it shortens
the lists of all snapshots it reads, and hands over those of Go it changed. With
`TurnContext.fresh` it does not read the ones of Go, so Go asks or finds out
itself, and only when one of them names more than 200 documents. A host that does not know the question
leaves them as they are.

`refresh_materials` is for a batch in which more than one call gave a patch.
Those were made side by side, so a tool one call activated shows nothing of a
credential another one saved, and the last `toolRun` has lost what the others
marked. The call comes when all results are in: `step` counts all of them, `run`
is the `toolRun` in use, and their rows are in the database. The patch has every
top-level name and every field of `input` that any of `patches` has. It is
evaluated on every request, and `Unavailable` means to ask again.

`look_again` is for what changes without a call of the turn. The previous engine
looked at the sandbox whenever it assembled a request, also the one for a
summary, and listed the documents and skills anew once a summary had replaced
the history. Go asks before it assembles a request, when `materials_json.lookup`
is an object and one of these holds:

- The request offers `lobe-cloud-sandbox`, or it offers `builtin-skills` and the
  turn has no device. The previous engine did not look otherwise, for example
  for the last request of a turn that has to finish.
- The request shows one of the facts below, and `materials_json.live` is an
  object. The previous engine looked all of them up for every request, whether
  the model saw them or not.
- The last summary in the history is not `lookup.compressionId`. Then
  `arguments_json` has `relist`.

It does not ask for the first request when this server assembled it or collected
the materials for it (`TurnContext.fresh`), nor for an estimate. `step` names what the turn changed since its start, as for a tool:
`activatedToolIds`, and `device` with `deviceScope` once the model picked one.
`arguments_json` is:

| Field               | Content                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `enabledToolIds`    | The tools the request offers                                                                                                    |
| `messages`          | `{id, role, createdAt?}` of the last summary, of the last message of the user and of the one before it, as far as there are any |
| `visibleMessageIds` | Messages of the user that the limit of the history leaves in the request                                                        |
| `sandbox?`          | `materials_json.sandbox`, unread                                                                                                |
| `relist?`           | `{activatedSkills, agentMode}`: the entries of `input.skillsConfig` that are `activated`, and whether the agent mode is on      |
| `facts?`            | The fields of `input` that the request shows, see below                                                                         |
| `referring?`        | `{content, role}` of the messages that name a topic or a document, and of the last message of the user                          |
| `documentReads?`    | `{documentId, agentId?}` of the documents the conversation has text of                                                          |

The patch has `sandbox` as a whole when it changed. After `relist` it also has
`lookup`, `toolRun` and, in `input`, the lists and their notes of changes. Of
`facts` it has those that changed, in `input`, with a new `toolRun`.

| Fact                                                                                                     | The request shows it when                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `additionalVariables`                                                                                    | It has a placeholder of `live.variables`, or `contextReplay.runtimeContext` a `replyLanguage`, which is `language` of the variables |
| `agentDocuments`                                                                                         | One of them is always in the prompt. The list of the others is made once for a run                                                  |
| `agentManagementContext`                                                                                 | It lists agents, plugins or models                                                                                                  |
| `agentAccountContext`, `agentBuilderContext`, `groupAgentBuilderContext`, `planTodo`, `workspaceContext` | They have something to tell: a plan, a workspace                                                                                    |
| `topicReferences`, `documentReferences`                                                                  | The last message of the user names one, or without `contextReplay` any message                                                      |
| `revokedDocumentReads`                                                                                   | There are `documentReads`                                                                                                           |
| What `live.always` names                                                                                 | Always. It is `additionalContexts` for a run that its caller can give new ones                                                      |

Go also asks for a fact that an earlier request showed, as it may be back. It
finds a placeholder only in a request that is assembled. When the one before had
none, Go asks after that and assembles the request again if there is an answer.
This server never reads the conversation for `facts`.

`materials_json.sandbox` is `{variables, changes?, tail?, snapshot?}`. While a
request describes the sandbox, `variables` go into `input.additionalVariables`,
`changes` are `input.sandboxChanges`, and `tail` goes behind all other
`input.additionalContexts`. `snapshot` is only for this server. It is not sealed:
it decides nothing but text of the prompt, all of which Go writes itself.

It is evaluated on every request. `Unavailable` means to ask again. When it is
refused for good, the last answer stays in use and Go logs a warning.

## Late results

When a `tool_result` signal gets `TURN_ENDED`, this server updates the card of
the ended turn itself. It finds the row by `tool_message_id` and
`metadata.turnAction.dispatchId`, so Go has to write that key. The content is
only replaced while it is still what the turn left there: `Tool execution was
aborted by user.` or `current_json.content` of the response, which Go sets when
it left anything else.

A turn that was stopped (`interrupted`) keeps its cards, as with the previous
engine: neither Go nor this server uses what a tool still returns after the
stop. Only a command that was left to a device reports on its card later.

## Decisions

`TurnService.Signal`, sent by this server when a user decides:

| Kind       | `signal_id`                                  | Content                                                                     |
| ---------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| `decision` | `decision:<resolution_id>:<tool_message_id>` | `kind`: `approve`, `reject_continue`, `answer`, `skip`. One signal per call |
| `stop`     | `decision:<resolution_id>:stop`              | `reason: "user_stopped"`                                                    |

- `tool_message_id` names the call. `action_id` is not set.

- `batch_size` calls share a `resolution_id`. Apply them together. When one of
  them is refused, drop those that arrived: the user gets the whole batch back.

- `arguments_json` of an approval is what the call runs with. It is always sent
  and may equal what the model wrote.

- `answer.state_json` is merged into the state of the row, unless its `type` is
  `"blocked"`, which replaces it: a hook withheld the answer.

- `reason` is the user's own text. Empty when there was none.

- `CONFLICT` (another decision came first) and `TURN_ENDED` are final. After any
  other failure the same signal comes again.

- Before a stop or an expiry, this server marks the waiting cards as aborted and
  closes their review records, as the previous engine does.

## Other signals of users

| Kind                | `signal_id`                                  | Sent when                                                                                    |
| ------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `stop`              | `stop:<turn>`, `expired:<turn>`              | A user or a service stops the turn, or its approval waited for 24 hours (`approval_expired`) |
| `steer`             | The ID of the entry, also `steer.id`         | A message for the turn. `metadata_json.turnLink.queuedEntryIds` names the entry              |
| `withdraw_steer`    | `withdraw:<entry>`                           | The sender takes the message back                                                            |
| `finish_early`      | `early:<entry>`, `early:<entry>:<new entry>` | A message that cannot join is first in the queue, and again when another one comes behind it |
| `switch_model`      | `switch:<command>`                           | With the route, the whole list of definitions, and `model` and `payload` of the materials    |
| `claim_client_tool` | `claim:<dispatch>:<client>`                  | A browser wants to run the call. Its result carries the `grant` of the answer                |
| `tool_result`       | `device_result:<dispatch>`                   | The result came from a browser, or from a device through the previous gateway                |
| `client_ready`      | `client:<call>`                              | A client of the user can run the model request the turn waits with                           |
| `tool_input`        | `input:<resolution request>`                 | The user answered an MCP server                                                              |

- Nobody sends `plan_update` or an external event. The previous engine looks its
  facts up again for a request, and `materials_patch_json` of a result and
  `look_again` do that.
  Agents with a program of their own never run as a Go turn.
- A message with `FULL` or `TURN_ENDED` goes to the queue instead.
- `not_found` for a turn without `metadata.turn.epoch` ends it here, and the
  `finished` steps below run as if Go had sent them (`<turn>/finished`).

## Models on a device of the user

`RelayModelCall` has a client run one model request and streams what it sends.
A route with `relay` set asks for it.

- `call_id` is `<turn>:<step>:<model call>:<attempt>` and names one request.
  `previous_call_id` is the one it takes the place of: this server cancels it on
  the device and drops its output.
- `chunks` are the normalized events of the model, in order. Empty ones say that
  the call goes on. One comes at least every 15 seconds, and after a minute
  without any the engine takes this server for lost. `end` or `failed` is always last. A stream that ends without
  either lost its host: send the request again under a new `call_id`, and do not
  count an attempt. After five of them in a row that had begun to answer, the next
  ones are attempts of the model that failed.
- `failed.error_json` is what the previous engine threw. With `failed.wait`, park
  the turn as `waiting_for_client` until `expires_at_ms`, show `notice_json` on the
  answer, and end the turn with `expired_error_json` after that. The parked step
  does not count, nor does a call that was offered to nobody (`no_executor`).
- `client_ready` (`client:<call_id>`) says that a client takes the parked call.
  `llm_executor_json` names it, for this call and those that follow. The request
  goes out again with `wait_until_ms`, so that a turn never waits longer than its
  first wait allowed. Of several clients one is accepted.
- `switch_model` ends the wait as well. The request goes out to the new model, and
  the time to wait begins anew if that one needs a device too.
- A summary never waits: without a client the history goes out whole.
- A child is asked for on the channel of its parent, which `llm_executor_json`
  names. A turn of a visitor gets `PermissionDenied`.
- The gateway asks every client that is signed in with its own login, and one with
  a ticket if it connected with the capability `go_llm_relay@1`. A request that
  reaches nobody counts as one without a client.

## Turns without Go

Once a minute one replica starts turns again that are `running`, have no
`metadata.turn.epoch` and are two minutes old. It also renews the run slot and
the run meter of every running turn, a child for its parent.

A deletion of a conversation, an agent, an account or a workspace notes the
turns below it in the same transaction. After it, each of them gets one `Purge`,
which is repeated until it succeeds. A deletion that is rolled back purges
nothing.

## OnTurnEvent

Every event is stored with its transition and repeated until it is confirmed.
It is recognized by `event_id` for 7 days, and each of its steps is done once.

| Kind                 | Send it after                                                                                                     | What happens here                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval_requested` | The operation is `waiting_for_human` and the tool rows carry `intervention` (`pending`, `batchId`, `operationId`) | The `beforeHumanIntervention` hook, then the review records and the notification. Nothing when a call was decided meanwhile                               |
| `parked`             | The operation has the status in the event                                                                         | `waiting_for_human`: signals, `onComplete` hooks, task board, fee, run slot. `waiting_for_async_tool`: signals. All: run meter                            |
| `resumed`            | The operation is `running` again                                                                                  | Takes the run slot without a limit, run meter, shows the turn as running on its topic again                                                               |
| `tool_cancelled`     | The stop was decided                                                                                              | Cancels the calls on the replica that runs them, also calls that arrive later, and stops the children they started that have not ended                    |
| `step_completed`     | Any step, only when `StartRequest.step_events` was set                                                            | Progress of a sub-agent on the channel of its parent, then the `afterStep` hooks. Failures are only logged. Nothing happens once `finished` was handled   |
| `finished`           | The end is committed: operation, messages, topic, thread, usage                                                   | Result for the parent, signals, verify plan, hooks, run slot, fee, open reviews, steers back into the queue, next message, `AttachTrace` with the signals |

- `parked`, `resumed` and `finished` of one turn come in order, each after the
  previous one was confirmed. `approval_requested`, `tool_cancelled` and
  `step_completed` must not hold the others back.
- `Unavailable`, `DeadlineExceeded`, `Unknown` and `Internal`: send again.
  `NotFound`, `PermissionDenied` and `InvalidArgument` will not change.
- Give a call at least 60 seconds. It goes on here when Go stops waiting, and
  the next try joins it.
- `finished` is refused with `unavailable` until the operation has ended. Go ends
  it also when the conversation was deleted.
- `Finished.reason` is the `completion_reason` of the operation, except
  `"timeout"` when Go stopped a child at its own time limit.
- `Finished.final_message_id` is the last assistant message of the turn.
- A decision was another run in the previous engine. Messages and `finish_early`
  from before it stay out of the requests after it, until a new one arrives.
- `Finished.steers`: only those no model request has used. Those with
  `join_only` are dropped here, their sender keeps them.
- `ApprovalRequested.unknown_api`: one of the calls names an API no definition
  of the turn has.

### Who asks for step events

`wantsStepEvents(hooks, lineage)` of `steps.ts` gives `StartRequest.step_events`.
Whoever starts the turn also registers its hooks in `hookDispatcher` under the
turn ID, and stores those with a webhook in `metadata._hooks`.

### What the events read

The turn ID is one that `isGoOperation` recognizes. These have to be stored by the first commit or
kept up to date by Go:

| Place                            | Key                                                                                                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_operations`               | `status`, `completion_reason`, `error`, `model`, `provider`, `started_at`, `step_count`, `max_steps`, `force_finish`, `usage`, `cost`, `parent_operation_id`, `task_id`, `trigger`                                      |
| `agent_operations.metadata`      | `_hooks`, `agentSignal`, `lineage` (with `progressAnchor` for a sub-agent), `timeLimit` `{deadline, timeoutMs}`, and for a group member `groupMemberBridge`. Not the hooks `sub-agent-bridge` and `group-member-bridge` |
| `agent_operations.metadata.turn` | `assistantMessageId`, the first answer of the turn. What a group member said is looked up below it                                                                                                                      |
| `agent_operations.app_context`   | `sourceMessageId`, `scope`, `groupId`                                                                                                                                                                                   |
| Assistant rows                   | `metadata.operationId`                                                                                                                                                                                                  |
| Tool rows                        | `metadata.turnAction.dispatchId`                                                                                                                                                                                        |
| `scope` of a child               | `parent_turn_id`, `parent_dispatch_id`                                                                                                                                                                                  |

`groupMemberBridge`: `{anchorMessageId, expectedMembers, groupToolMessageId,
mode, onComplete, parentOperationId, threadId}`. `anchorMessageId` is
`MemberAnchor.id`, or the row of the call when there is a single member.
