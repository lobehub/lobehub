# HostService contract (Go -> LobeHub Server)

What `ExecuteTool` and `OnTurnEvent` expect and return, field by field. Types
live in `runtime.ts`, `reply.ts`, `question.ts` and `toolRow.ts`.

## ExecuteToolRequest

| Field                                                                   | Rule                                                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `dispatch_id`                                                           | One per call. Child turn IDs derive from it                                                                      |
| `turn_id`, `scope`                                                      | Ownership is read from the operation row. The scope only has to agree: `NotFound` / `PermissionDenied` otherwise |
| `step_index`, `assistant_message_id`, `tool_message_id`, `tool_call_id` | Both rows must be committed before the call. Tools read them                                                     |
| `identifier`, `api_name`, `arguments_json`                              | As the model gave them, not repaired                                                                             |
| `source`                                                                | `message_plugins.type`                                                                                           |
| `manifest_json`                                                         | The definition Go stores. Empty only for a builtin tool of the catalog. It holds no connection                   |
| `deadline_ms`                                                           | Absolute Unix ms. 0 means none. At the deadline the tool is cancelled                                            |
| `runtime_json`                                                          | `{"run": string, "step": ToolStepFacts}`                                                                         |
| `continuation`, `answer_json`                                           | Returned from a `Deferred`. Empty on a first call                                                                |

### runtime\_json

`run` is opaque: `materials_json.toolRun`, sent by `Start` and replaceable by
`plan_update` / `materials_patch_json`. It is bound to the turn ID.

`step` (every key optional unless marked):

| Key                              | Value                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------- |
| `mode` (required)                | `batch` when the model asked for several server tools at once, else `single` |
| `model`, `provider` (required)   | In use now, after a model switch                                             |
| `attempt`                        | 1 for the first run. Default 1                                               |
| `callIndex`                      | Calls of this very tool in this turn, including this one. Default 1          |
| `activatedToolIds`               | Tools activated since the turn started, in order                             |
| `activatedSkills`                | Skills the conversation activated so far                                     |
| `currentTodos`, `todoCallStreak` | In a batch: as the previous todo call of the batch left them                 |
| `discoveredAgentFiles`           | `{deviceId, dirs, instructionPaths, skills}`                                 |
| `device`, `deviceScope`          | `binding.device` once it is not the one the turn started with                |
| `cost`, `usage`                  | Totals of the turn before this call, as stored on the operation              |

## Sending again

- At most one run per `(dispatch_id, step.attempt, continuation)`, over all
  replicas. Sending the same request again returns its reply, or follows the
  running call until `deadline_ms`.
- Replies are kept for one hour after they were made.
- A `Deferred` that Go never received is not signalled. Send the same request
  again to get it.

| Connect code                                                            | Meaning                                                                                            |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `Unavailable`                                                           | The tool did not start, or this replica cannot tell. Sending the same request again is always safe |
| `DeadlineExceeded`                                                      | It started, and no reply came by `deadline_ms`. The outcome is unknown                             |
| `NotFound`, `PermissionDenied`, `InvalidArgument`, `FailedPrecondition` | Refused for good, nothing ran. `FailedPrecondition`: the turn has already ended                    |

After `Accepted` there is no Connect error from the tool itself. Every failure
is a `ToolResult` with `success=false`.

If the stream is gone when the call replies, the `ToolResult` comes as
`TurnService.Signal(tool_result)`. `signal_id` is stable for one run, and the
signal is repeated until `ACCEPTED`, `DUPLICATE`, `CONFLICT` or `TURN_ENDED`.
Go may therefore see one result twice, over a stream and as a signal.

## ToolResult

| Field                             | Content                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `content`                         | What the model reads. Already archived or cut to the length limit                                                         |
| `state_json`                      | The complete plugin state. Replaces what the row holds. Empty when there is none                                          |
| `error_json`                      | The error as stored on the row, any JSON value. `kind: "retry"` asks for another try and only appears on attempts 1 and 2 |
| `success`, `stop`                 | As the tool returned them                                                                                                 |
| `started_at_ms`, `finished_at_ms` | Clock of this server                                                                                                      |
| `materials_patch_json`            | Only sent when a tool changed materials Go cannot derive itself (credentials)                                             |
| `metadata_json`                   | One object, see below                                                                                                     |
| `grant`                           | Never set                                                                                                                 |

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
| `child`  | Waits for one sub-agent (`child_turn_id`) or for group members (`anchors`) | Go answers when the children end. Do not call again. No continuation                                        |
| `input`  | An MCP server asks the user. `request` is an `McpInputRequest`             | Call again with `continuation` and `answer_json`. At `next_check_ms` call again with an empty `answer_json` |
| `remote` | A device command reports by itself. `state` is its card                    | The report arrives from outside. At `next_check_ms` call again with `continuation`                          |

`approval` is not used. `next_check_ms` is absolute Unix ms, 0 for none. The
request that goes on carries the same `dispatch_id` and `attempt`, and a new
`deadline_ms`.

`request_json`, only the keys that exist:

| Key        | Content                                                                               |
| ---------- | ------------------------------------------------------------------------------------- |
| `state`    | Merge into the plugin state of the row                                                |
| `metadata` | Merge into the metadata of the row                                                    |
| `anchors`  | Tool rows to insert below the same assistant message, by ID, ignoring ones that exist |
| `request`  | The question for the user                                                             |

`MemberAnchor`: `id`, `toolCallId`, `agentId?`, `state?`, `metadata?`, and
either `childTurnId` (its end fills the row) or `settled: true` with `content?`
and `error?` (the member did not start).

A child may end before its `Deferred` reaches Go.

`answer_json` is `Record<requestKey, {action: "accept"|"decline"|"cancel",
content?}>`. `readAnswers` checks it. A bad answer ends the call with a failure,
so the user's route has to check it first.

## Internal calls

`identifier: "lobehub-internal"`. Not offered to the model. Same envelope, no
hooks.

| `api_name`             | `arguments_json`                                                                | Result                                                                     |
| ---------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `archive_tool_result`  | `{identifier, apiName, content}` of the device tool. `tool_call_id` is its call | `content` is the text for the model. When the archive fails it is only cut |
| `save_generated_image` | `{data, mimeType?}`, base64                                                     | `state_json` is `{fileId, url}`                                            |

## Late results

When a `tool_result` signal gets `TURN_ENDED`, this server updates the card of
the ended turn itself. It finds the row by `tool_message_id` and
`metadata.loopAction.dispatchId`, so Go has to write that key. The content is
only replaced while it is still what the turn left there: `Tool execution was
aborted by user.` or `current_json.content` of the response, which Go sets when
it left anything else.
