---
name: heterogeneous-agent
description: 'Use for external-agent launchers and execution identity, Claude Code/Codex adapters, IPC, event mapping, sessions, persistence and tool-call chains.'
---

# Heterogeneous Agent Development

Use this skill when the bug or feature lives in the external CLI agent pipeline, not the normal server-side agent runtime.

## Use This Skill For

- Changing how a harness launches (one-shot CLI argv, `lh` guide, provider binding) in `packages/heterogeneous-agents/src/adapters/<harness>/runtime.ts`; ACP/RPC harnesses start over their session transport instead (a harness's `session.ts`, `pi/rpc/`, or the shared `src/core/acp/`)
- Editing an adapter under `packages/heterogeneous-agents/src/adapters/`
- Changing CLI/Desktop dispatch launchers, including OpenClaw/Hermes, or debugging task-comment authorship
- Debugging `heteroAgentRawLine` transport, `window.__HETERO_AGENT_TRACE`, or `executeHeterogeneousAgent`
- Fixing Claude Code stream-json bugs such as duplicate partial/full chunks, broken `message.id` boundaries, missing `tool_result`, TodoWrite state drift, or subagent thread routing
- Fixing Codex JSONL bugs such as mixed multi-tool messages, broken turn boundaries, or missing tool-result mapping
- Fixing step-boundary, tool persistence, subagent thread, or resume bugs in Claude Code / Codex flows
- Reproducing multi-tool mixing, orphan tool messages, or stuck tool-result loading

## Pipeline Map

1. CLI raw stdout / JSONL
2. Electron main spawns the CLI and broadcasts `heteroAgentRawLine`
3. Adapter maps raw provider events into `HeterogeneousAgentEvent`
4. `executeHeterogeneousAgent` persists assistant/tool messages and forwards stream events
5. `createGatewayEventHandler` hydrates the UI
6. Only after this path looks correct should you move on to `agent-tracing` or context-engine debugging

## Package Layout

Code specific to one harness lives in its folder `packages/heterogeneous-agents/src/adapters/<harness>/` (adapter, session, launch, permission, quota, transcript); shared ACP code lives in `src/core/acp/`, and `spawn/`, the coordinators, `quota/` and `transcript/` keep only harness-neutral code. Static per-harness facts (image input, CLI detection, provider binding, server default, session initial model, appended system prompt) live in each folder's `definition.ts`, listed in `adapters/definitions.ts`; `config.ts`, `imageInput.ts`, `providerBinding/` and `adapters/registry.ts` derive their tables from it, and `adapters/definitions.test.ts` fails when one of them names a harness type again. A harness folder mixes browser-safe and Node-only files: `src/runtimeBoundary.test.ts` fails when a `browser-entries.json` entry reaches a Node file, for example an adapter importing its own `session.ts`. How a harness launches lives in its Node-only `runtime.ts`, registered in `adapters/runtimes.ts`: Desktop (`apps/desktop/src/main/modules/heterogeneousAgent/spawnPlan.ts`) and `lh hetero exec` (`spawn/spawnAgent.ts`) both build their argv from it, and `spawnPlan.argv.test.ts` and `spawnAgent.argv.test.ts` snapshot each host's argv.

## Read These Files First

- `apps/desktop/src/main/controllers/HeterogeneousAgentCtr.ts`
- `packages/heterogeneous-agents/src/adapters/claudeCode/runtime.ts`
- `packages/heterogeneous-agents/src/adapters/codex/runtime.ts`
- `packages/heterogeneous-agents/src/adapters/claudeCode/adapter.ts`
- `packages/heterogeneous-agents/src/adapters/codex/adapter.ts`
- `src/store/chat/slices/agentRun/actions/transports/hetero/heterogeneousAgentExecutor.ts`
- `src/store/chat/slices/agentRun/actions/__tests__/heterogeneousAgentExecutor.test.ts`

## Default Debug Order

1. Prove whether the raw CLI output is correct before touching UI code. The app records every real session — read the most recent one via `cat .heerogeneous-tracing/.last-live-trace` rather than hand-rolling a `claude -p` repro (see references/debug-workflow.md §2).
2. If raw output is correct, compare it with adapter output. In dev, `executeHeterogeneousAgent` exposes `window.__HETERO_AGENT_TRACE`.
3. If adapted events look correct, inspect `persistToolBatch`, `persistToolResult`, step transitions, and subagent routing.
4. Turn the repro into a focused test before fixing.
5. Only after the transport/adapter/executor path looks sound should you debug later-stage message processing.

## Critical Invariants

- One raw tool item must map to one stable `ToolCallPayload.id`.
- A new main-agent step must emit a boundary signal before events are forwarded to the new assistant.
- In Claude Code, multiple assistant events with the same `message.id` are one turn, not multiple turns.
- In Claude Code, `tool_result` lives in `type: 'user'` events, not assistant events.
- In Claude Code partial mode, `message_delta.usage` is authoritative; do not trust echoed usage on every assistant block.
- `persistToolBatch` must pre-register assistant `tools[]` before creating tool messages.
- Every tool message must keep `parentId` equal to the owning assistant and `tool_call_id` equal to the tool id.
- `tool_result` must resolve an existing `toolMsgIdByCallId`.
- Subagent chunks must stay in thread scope and must not be forwarded into the main assistant stream.
- Never clear the global `toolMsgIdByCallId` map at main step boundaries.

## Dispatched Run Identity

A connector or desktop process can itself run inside another Agent's conversation. Its inherited environment identifies the launcher, not the dispatched Agent.

- Build child identity from the current dispatch. Clear inherited `LOBEHUB_AGENT_ID`, `LOBEHUB_ASSISTANT_MESSAGE_ID`, `LOBEHUB_TASK_ID`, and `LOBEHUB_WORKSPACE_ID`; replace `LOBEHUB_TOPIC_ID` and `LOBEHUB_OPERATION_ID` with the dispatched values. Inject optional context only when supplied by the current dispatch; absent values must not retain ancestor identity.
- Name the same identity in the turn, not only in the env: the model cannot see its environment without a tool call. `formatRunIdentityContext` (`packages/heterogeneous-agents/src/lobeHubSystemPrompt.ts`) renders a `<lobehub_run topic_id agent_id workspace_id />` block that opens every turn's `systemContext` — `prepareHeteroRun` for the cloud sandbox and device paths, `buildLocalHeterogeneousSystemContext` for desktop-local runs. Build it from the values the launch exports, and leave an id out rather than guess it.
- Keep authorship independent of authentication. Clearing `LOBEHUB_JWT` or falling back to user credentials must not change the executing Agent. Never infer the author from the topic owner or task assignee.
- In `apps/cli/src/commands/task/lifecycle.ts`, `lh task comment` must refuse to post when topic or operation context exists but the Agent ID is missing or blank. Ordinary terminal comments without execution identity remain user-authored. Misattributed Agent progress can otherwise become human `<user_feedback>` in later task runs.

Check all four launch surfaces when changing this contract or adding a launcher:

| Surface                 | Entry point                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| CLI Agent dispatch      | `apps/cli/src/device/agentRun.ts` — `spawnHeteroAgentRun` (Agent ID forwarded by `apps/cli/src/commands/connect.ts`) |
| CLI OpenClaw/Hermes     | `apps/cli/src/tools/heteroTask.ts` — `runHeteroTask`                                                                 |
| Desktop Agent dispatch  | `apps/desktop/src/main/controllers/HeterogeneousAgentImpl.ts` — `spawnLhHeteroExec`                                  |
| Desktop OpenClaw/Hermes | `apps/desktop/src/main/controllers/GatewayConnectionCtr.ts` — `runHeteroTask`                                        |

Regression coverage must include a clean environment, conflicting ancestor identity, and missing current Agent/optional context. Check both OpenClaw and Hermes on CLI and Desktop, plus task comments after JWT fallback. Mocked spawn assertions verify environment construction, not end-to-end propagation through an external runtime.

## Appended System Prompt (Claude Code)

The agent's core instruction (`systemRole`) reaches Claude Code as part of its own system prompt, never as words in the user's turn (`systemContext` opens the turn instead). A harness gets it only when its `definition.ts` sets `appendsSystemPrompt` (read through `usesHeterogeneousAgentSystemRole`); only Claude Code does.

- `buildHeterogeneousSystemPrompt` (`packages/heterogeneous-agents/src/lobeHubSystemPrompt.ts`) composes the text for both paths: a one-line LobeHub identity, the file-upload rule, then the core instruction. Add a rule there only when every run needs it.
- A rule for one kind of run goes into that run's `systemContext` instead, which opens every user turn and reaches every agent type through every `lh` version: a share visitor's run (`shareGate` in `prepareHeteroRun`) opens with `shareVisitorContextPrompt` (visitor, not owner; deliver with `lh work create`). The same run sets `denyToolPermissions`, so `lh hetero exec` answers each Claude Code tool permission request with a deny and a reason (`denyToolPermissions` in `adapters/claudeCode/permission/responder.ts`) instead of a card nobody may approve. An older `lh` ignores the flag, so `dispatchToCliDevice` sends such a Claude Code run only to a connection advertising `deny-tool-permissions-v1` (`checkDenyToolPermissionsSupport`) and refuses it otherwise.
- Dispatched runs (`prepareHeteroRun`) send the system prompt as `systemPrompt` through the device gateway, the desktop gateway (`spawnLhHeteroExec`) and the sandbox payload into the `lh hetero exec` stdin envelope. An older `lh` ignores the field.
- Desktop-local runs build it in the renderer and send it over IPC (`localSystemPrompt`); a share run is always server-dispatched.
- `prepareClaudeCodeSystemPrompt` (`packages/heterogeneous-agents/src/adapters/claudeCode/systemPrompt.ts`) adds nothing, with a `console.warn`, for Claude Code below 2.0.33 or with an undetected version, and when the launch already appends its own system prompt. Check these first when an agent ignores its instruction.

## Common Bug Patterns

- Claude Code duplicates text or thinking:
  check whether partial deltas and the later full assistant block are both being emitted.
- Claude Code opens too many assistant messages:
  check whether the adapter is cutting steps on every assistant event instead of only on `message.id` changes.
- Claude Code tool results never land:
  check whether `type: 'user'` `tool_result` blocks are being ignored because the code only inspects assistant events.
- Claude Code TodoWrite cards look stale:
  check whether synthesized `pluginState.todos` is being attached at tool-result time.
- Claude Code subagent transcript leaks into the main bubble:
  check `parent_tool_use_id` handling and whether subagent chunks are being forwarded to the main gateway handler.
- Multiple Codex tools collapse into one assistant message:
  first check whether the adapter emits a usable step boundary such as `newStep` or an equivalent turn-change signal.
- Orphan tool messages:
  first check step-transition ordering and whether `persistToolBatch` Phase 1 ran before tool message creation.
- Tool bubble stays loading:
  look for `tool_result for unknown toolCallId` and missing `result_msg_id` backfill.
- Subagent tools show up in the main bubble:
  check for subagent chunks reaching the main gateway handler.
- Wrong terminal-error guide (e.g. "usage limit reached" shown for a network drop):
  a classifier is branching on a structured field whose mere presence isn't its meaning.
  Grep the field across all event states in a real trace before trusting it — see
  references/debug-workflow.md §8 (CC `rate_limit_info` rides on `status: "allowed"` too).

## References

- For commands, trace capture, invariants, and focused test commands, read [references/debug-workflow.md](./references/debug-workflow.md).
- When a change can move gateway-mode Claude Code latency (CLI ingest batching, `spawnAgent` startup, server `heteroIngest` / `heteroFinish`, intervention delivery), run `bun run bench:cc-gateway --agent <agentId>` in `apps/cli` against a connected device before and after, and compare with `apps/cli/scripts/bench/ccGatewayLatency/budgets.ts`, which defines each metric and records the baseline.
- Live official-model compatibility checks are available only through explicit
  user invocation of `/testing-heterogeneous-agents` in Claude Code or
  `$testing-heterogeneous-agents` in Codex. Do not automatically load or run that
  skill during diagnosis. Its failed-cell evidence can be used here for diagnosis
  or a code fix.
