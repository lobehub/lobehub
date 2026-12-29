import type { ChildProcess } from 'node:child_process';
import { platform } from 'node:os';
import { PassThrough, pipeline as pipeStreams } from 'node:stream';
import { finished } from 'node:stream/promises';

import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { CodexCollaborationMode, HeteroPermissionMode } from '@lobechat/types';
import { isHeteroPermissionMode } from '@lobechat/types';
import { spawnManaged } from '@lobechat/utils/managedProcess';

import { ClaudeCodeAdapter } from '../adapters/claudeCode/adapter';
import {
  type ClaudeCodeControlRequest,
  type ClaudeCodeControlRequestHandle,
  ClaudeCodeLiveInput,
  resolveClaudeCodeLiveRuntimeEnd,
} from '../adapters/claudeCode/liveInput';
import {
  buildMcpStartupEvent,
  type ClaudeCodeMcpServerState,
  type ClaudeCodeMcpStartupResult,
  waitForClaudeCodeMcpStartup,
} from '../adapters/claudeCode/mcpStartupWait';
import {
  askThroughBridge,
  attachClaudeCodePermissionResponder,
  denyToolPermissions,
  guardPromptlessModeSwitches,
  isRunningAsRoot,
  PermissionModeReporter,
  resolveClaudeCodePermissionMode,
} from '../adapters/claudeCode/permission';
import { readClaudeCodeSessionCost } from '../adapters/claudeCode/sessionCost';
import { prepareClaudeCodeSystemPrompt } from '../adapters/claudeCode/systemPrompt';
import { readCodexSessionModel, resolveCodexInitialModel } from '../adapters/codex/modelResolution';
import {
  buildCodexLobeHubContextArgs,
  type CodexJwtFile,
  createCodexJwtFile,
} from '../adapters/codex/shellEnv';
import { getHarnessArgsBuilder, getHarnessRuntime } from '../adapters/runtimes';
import type { AskUserBridge } from '../askUser/AskUserBridge';
import { resolveHeterogeneousAgentCommand } from '../config';
import {
  spawnAntigravityAcpAgent,
  spawnCopilotAcpAgent,
  spawnCursorAcpAgent,
  spawnDevinAcpAgent,
  spawnDroidAcpAgent,
  spawnGrokAcpAgent,
  spawnTraeAcpAgent,
} from '../core/acp/spawnAgent';
import { AgentStreamPipeline, type UploadHeterogeneousImage } from './agentStreamPipeline';
import { resolveCliSpawnPlan } from './cliSpawn';
import type { AgentPromptInput, BuildAgentInputOptions } from './input';
import { buildAgentInput } from './input';
import { createMcpStatusRedactingTee } from './mcpStatusRedactingTee';
import { getHeterogeneousAgentSpawnEnv } from './presetEnv';
import { assertSpawnableWorkingDirectory } from './workingDirectory';

export interface SpawnAgentOptions {
  /** Registered local heterogeneous-agent type key. */
  agentType: string;
  /** Bridge for bidirectional question requests emitted by ACP agents. */
  askUserBridge?: AskUserBridge;
  /**
   * (native Codex app-server only; `spawnAgent` ignores it) The Codex Plan
   * switch: the collaboration mode every turn sends.
   */
  collaborationMode?: CodexCollaborationMode;
  /**
   * Override the CLI binary name. Defaults to the agent's standard executable.
   * Use this when the binary lives at a non-default
   * path or is wrapped by a launcher.
   */
  command?: string;
  /**
   * Version of the CLI being spawned, when the caller detected it. Claude Code
   * gets the `lh` guide as a skill only on a version known to load one.
   */
  commandVersion?: string;
  /**
   * Whether the run answers a LobeHub conversation, which gives Claude Code
   * the `lh` guide as a skill. Defaults to whether `env` names a topic; a
   * prewarmed run has none yet but always answers one.
   */
  conversation?: boolean;
  /** Working directory for the spawned child. Defaults to `process.cwd()`. */
  cwd?: string;
  /**
  /**
   * (Claude Code only) The prompt, for a process started before it exists: a
   * prewarmed run spawns now and gets its first message when the user sends.
   * Replaces `prompt`; `spawnAgent` resolves once it has settled.
   */
  deferredPrompt?: Promise<AgentPromptInput>;
  /**
   * (Claude Code, with `permissionMode` prompts) Deny every tool permission
   * request with a reason instead of raising a card: nobody may approve for
   * the run, as in a share visitor's run on the agent owner's machine.
   */
  denyToolPermissions?: boolean;
  /** Create a dedicated Unix process group. Disable beneath a detached wrapper. */
  detached?: boolean;
  /** Extra environment variables merged on top of `process.env`. */
  env?: Record<string, string>;
  /** Extra CLI arguments appended after the agent's preset flags. */
  extraArgs?: string[];
  /**
   * (Claude Code only) Pass `--include-partial-messages` so the CLI streams
   * delta chunks instead of only complete blocks. Off by default — terminal
   * runs and bulk-ingest flows usually want fewer events. Turn on when a
   * connected client renders live token streaming.
   */
  includePartialMessages?: boolean;
  /** Initial model selected through the agent protocol after session setup (Droid/TRAE ACP). */
  initialModel?: string;
  /**
   * Image normalization options (URL fetch + on-disk cache + path
   * materialization). Forwarded to `buildAgentInput`. When `prompt` is a
   * plain string this is unused.
   */
  inputOptions?: BuildAgentInputOptions;
  /**
   * (Claude Code only) Keep stdin open while the session can still use input,
   * exposing `sendUserMessage` / `interruptTurn` on the handle. Runtime end is
   * then reported once at process exit instead of at every `result`.
   */
  liveInput?: boolean;
  /** `false`: a run answering a LobeHub conversation gets no `lh` guide skill. */
  lobeHubCli?: boolean;
  /**
   * (Claude Code `liveInput` only) Start Claude Code without its own MCP wait
   * (`MCP_CONNECTION_NONBLOCKING=true`) and hold the first message until its
   * MCP servers connect instead, reporting their progress. See
   * `waitForClaudeCodeMcpStartup`. Absent: Claude Code waits by itself.
   */
  mcpStartupWait?: SpawnAgentMcpStartupWait;
  /**
   * Optional tee for the child's RAW stdout bytes, invoked synchronously for
   * every chunk BEFORE the adapter sees it. The pipeline still consumes stdout
   * normally — this is a pure side-channel. `lh hetero exec --raw-dump` wires
   * it to a file writer so the untouched stream-json can be inspected after the
   * fact (e.g. to tell a CC-side empty `tool_result` apart from an adapter
   * extraction bug, which the adapted/ingested view alone can't distinguish).
   */
  onRawStdout?: (chunk: Buffer) => void;
  /**
   * Operation id stamped onto every emitted `AgentStreamEvent`. For ingest-
   * connected runs this is the server-allocated op id; for standalone runs
   * (no `--topic` / `--operation-id`) the CLI generates a fresh uuid so
   * events still carry the conventional shape.
   */
  operationId: string;
  /**
   * (Claude Code `liveInput` with an `askUserBridge`) The permission mode the
   * topic picked. Claude Code then asks the host before acting as the mode
   * requires, the bridge raises a card per request, and the mode Claude Code
   * reports is emitted as `step_complete { phase: 'permission_mode' }`.
   * Absent: every action is allowed.
   */
  permissionMode?: HeteroPermissionMode;
  /**
   * User prompt. A plain string is sugar for a single text block; the array
   * form supports mixed text + image content blocks (URL / path / base64).
   * Translated to per-agent stdin + CLI flags via `buildAgentInput`.
   */
  prompt: AgentPromptInput;
  /** Resume an existing agent session by its native session id (CC) / thread id (Codex). */
  resumeSessionId?: string;
  /**
   * Cancels the start-up: image downloads stop, and a Claude Code process
   * already started while they ran is stopped without its prompt being written.
   * Once the returned promise resolves it has no effect; use `kill` then.
   */
  signal?: AbortSignal;
  /**
   * (Claude Code only) Text appended to the agent's own system prompt on every
   * launch, resumed ones included: the LobeHub agent's core instruction and the
   * platform rules the dispatcher adds to it. Unlike the prompt's system
   * context it never shows as words the user said. Ignored by a Claude Code
   * too old to take it; see `prepareClaudeCodeSystemPrompt`.
   */
  systemPrompt?: string;
  /**
   * Runtime uploader for tool_result images (CC `Read` on an image file). The
   * adapter emits the raw base64 on `pluginState.images`; the pipeline calls
   * this to swap each entry for an uploaded `{ fileId, url }` reference before
   * the event is persisted, so heavy base64 never reaches the ingest sinks.
   * Omit in standalone/offline runs — the pipeline then drops the image and
   * leaves the `[Image: …]` text placeholder as the fallback.
   */
  uploadImage?: UploadHeterogeneousImage;
}

export interface SpawnAgentMcpStartupWait {
  /** Whether the last run on this device saw claude.ai connectors; undefined when unknown. */
  expectClaudeAiConnectors?: boolean;
  /**
   * Each change of the server list while the first message is held. The run
   * also streams it as a `step_complete` with phase `mcp_startup`.
   */
  onProgress?: (servers: ClaudeCodeMcpServerState[]) => void;
  /** How the wait ended, once the first message is about to go out. */
  onSettled?: (result: ClaudeCodeMcpStartupResult) => void;
  /** Stop waiting and send the message now; same as `handle.skipMcpStartup`. */
  skipSignal?: AbortSignal;
}

export interface SpawnAgentHandle {
  /**
   * Async iterable of `AgentStreamEvent`s parsed + adapted from the child's
   * stdout. Yields events as they arrive; iteration ends after `stdout`
   * fully drains AND the adapter's `flush()` events have been delivered.
   */
  events: AsyncIterable<AgentStreamEvent>;
  /**
   * Resolves after process exit, which can precede stdio closure. OpenCode
   * exit 1 also waits for stdout to determine the outcome. Drain `events`
   * before awaiting `exit` when event ordering matters.
   */
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /**
   * Notify a session transport of host-initiated cancellation at the protocol
   * level (ACP `session/cancel`, RPC abort). Present only on session
   * transports — absent on one-shot CLI spawns where `kill` is the only
   * cancel channel. ACP SIGTERM closes the session without resending the
   * already-delivered signal; SIGINT retains protocol cancellation and its
   * grace timeout. SIGKILL remains a host-requested force-kill escalation.
   */
  interrupt?: (signal?: NodeJS.Signals) => void;
  /**
   * (Claude Code `liveInput` only) Stop the current turn without ending the
   * process, so background tasks keep running. False once input has closed.
   */
  interruptTurn?: () => boolean;
  /**
   * (Claude Code `liveInput` only) True while the first message is held for
   * MCP servers (`mcpStartupWait`). Follow-ups must wait as well, or they
   * would reach Claude Code before it.
   */
  isMcpStartupPending?: () => boolean;
  /**
   * Send a signal to the child. A dedicated Unix process group is signaled as
   * a tree; inherited-group children receive a direct signal because their
   * outer wrapper owns group-level cancellation.
   */
  kill: (signal?: NodeJS.Signals) => void;
  /** Spawned child PID, undefined if spawn failed pre-PID. */
  pid: number | undefined;
  /**
   * (Claude Code `liveInput` only) Write a stream-json `control_request` into
   * the running session; `undefined` once input has closed.
   */
  sendControlRequest?: (
    request: ClaudeCodeControlRequest,
  ) => ClaudeCodeControlRequestHandle | undefined;
  /**
   * (Claude Code `liveInput`, native Codex, Antigravity, Devin) Deliver a user message
   * into the running session; Claude Code reads it at its next tool boundary,
   * or starts a turn for it when idle; Codex adds it to the active turn
   * (`turn/steer`); Antigravity takes it into the running turn (another ACP
   * `session/prompt`).
   * Resolves false once the session takes no input — the caller then runs the
   * message as a new turn instead.
   */
  sendUserMessage?: (prompt: AgentPromptInput, options?: { uuid?: string }) => Promise<boolean>;
  /**
   * The agent's native session id, extracted from the `system:init` event.
   * Available after the `events` async iterable has been fully consumed.
   * Used by `lh hetero exec` to pass `sessionId` to `heteroFinish` so the
   * server can persist it for `--resume` on the next turn.
   */
  readonly sessionId: string | undefined;
  /**
   * (native Codex) The Codex Plan switch flipped mid-run: the thread takes the
   * collaboration mode from its next turn (`thread/settings/update`).
   */
  setCollaborationMode?: (mode: CodexCollaborationMode) => Promise<void>;
  /**
   * (Claude Code `liveInput` only) Stop waiting for MCP servers and send the
   * first message now. False when nothing is held any more.
   */
  skipMcpStartup?: () => boolean;
  /**
   * The child's stderr stream — caller can pipe to its own stderr or
   * collect for error reporting. The pipeline does not consume stderr.
   */
  stderr: NodeJS.ReadableStream;
  /** Wait for a runtime that negotiates live input during session startup. */
  steerCapabilities?: Promise<false | { acceptsImages: boolean }>;
  /** The live session accepts uploaded images with their follow-up message. */
  supportsSteerImageAttachments?: true;
}

const killProcessTree = (proc: ChildProcess, signal: NodeJS.Signals, detached: boolean): void => {
  if (!proc.pid) return;
  // `proc.killed` turns true as soon as `proc.kill()` delivers any signal, so it
  // cannot be the guard: it would swallow a SIGKILL sent to a process still
  // ignoring the SIGTERM before it.
  const leaderExited = proc.exitCode != null || proc.signalCode != null;

  // On Windows the spawn `detached` flag has different semantics; fall back
  // to a direct signal. Tree-kill via `taskkill` is what the desktop
  // controller does for end-user CC, but the CLI's primary use case is
  // sandbox + Unix dev terminals, so keep this minimal.
  if (platform() === 'win32') {
    if (leaderExited) return;
    try {
      proc.kill(signal);
    } catch {
      // already gone
    }
    return;
  }

  if (detached) {
    // The detached leader is the process-group leader, and the group outlives
    // it: Claude Code can exit on its own while its MCP servers or Bash tool
    // children keep running. Signal the group even after the leader exited so
    // a later kill or startup abort still reaches them. ESRCH means the group
    // is already gone.
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch {
      // Fall through to a direct signal when the process group is gone.
    }
  }

  if (leaderExited) return;

  try {
    proc.kill(signal);
  } catch {
    // already gone
  }
};

/** How long a process started for an input that then failed gets to honor SIGTERM. */
const STARTUP_ABORT_GRACE_MS = 5000;

/** Poll interval while waiting for a process group to drain after its leader exited. */
const GROUP_POLL_MS = 100;

/** True while any member of the detached group `pid` is alive (`kill(-pid, 0)` throws ESRCH once gone). */
const isGroupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** SIGTERM a process whose input never arrived; SIGKILL it if it outlives the grace. */
const stopStartedProcess = async (
  proc: ChildProcess,
  exit: Promise<unknown>,
  detached: boolean,
): Promise<void> => {
  const deadline = Date.now() + STARTUP_ABORT_GRACE_MS;
  killProcessTree(proc, 'SIGTERM', detached);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([
    exit.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), STARTUP_ABORT_GRACE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!exited) {
    killProcessTree(proc, 'SIGKILL', detached);
    return;
  }
  // The leader exiting does not mean cleanup is complete: its MCP servers or
  // hook children share the detached group and may ignore SIGTERM. The startup
  // path rejects without returning a handle, so nothing can stop them later.
  // Give the group the rest of the grace period to drain, then SIGKILL it.
  if (!detached || !proc.pid || platform() === 'win32') return;
  while (isGroupAlive(proc.pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, GROUP_POLL_MS));
  }
  if (isGroupAlive(proc.pid)) killProcessTree(proc, 'SIGKILL', detached);
};

/**
 * Spawn an external agent CLI (Amp, Claude Code, CodeBuddy, Codex, Cursor,
 * Factory Droid, Kimi Code, OpenCode, Pi, Qoder, or TRAE) and yield its stream as unified
 * `AgentStreamEvent`s. Used by `lh hetero exec` for both standalone
 * terminal runs and (later) sandbox-driven runs that ingest into the server.
 *
 * Stays minimal on purpose — no on-disk tracing, no proxy env composition,
 * no CLI-not-found classification. Those host concerns live in the desktop
 * main controller, which has its own spawn logic on top. The CLI sandbox is
 * a smaller environment where the minimal surface is correct.
 *
 * Returns a Promise because image normalization (URL fetch / file read) is
 * async. Claude Code starts while its images download (its argv never
 * depends on them); every other agent spawns once the input plan resolves.
 * Either way a failed image fetch rejects this Promise, after stopping a
 * child already started for it.
 */
export const spawnAgent = async (options: SpawnAgentOptions): Promise<SpawnAgentHandle> => {
  if (options.agentType === 'trae') return spawnTraeAcpAgent(options);

  const command = resolveHeterogeneousAgentCommand(options.agentType, options.command);
  const cwd = options.cwd || process.cwd();
  assertSpawnableWorkingDirectory(cwd);
  if (options.agentType === 'antigravity') {
    return spawnAntigravityAcpAgent(options, command, cwd);
  }
  if (options.agentType === 'copilot') {
    return spawnCopilotAcpAgent(options, command, cwd);
  }
  if (options.agentType === 'devin') {
    return spawnDevinAcpAgent(options, command, cwd);
  }
  if (options.agentType === 'grok-build') {
    return spawnGrokAcpAgent(options, command, cwd);
  }
  if (options.agentType === 'cursor') {
    return spawnCursorAcpAgent(options, command, cwd);
  }
  if (options.agentType === 'droid') {
    return spawnDroidAcpAgent(options, command, cwd);
  }

  // A run answering a LobeHub conversation (`lh hetero exec --topic`) gets the
  // `lh` guide as a Claude Code skill rather than in the user's turn. The
  // caller's env, not the inherited one: a standalone run nested inside some
  // other conversation is not answering it.
  const runtime = getHarnessRuntime(options.agentType);
  if (options.deferredPrompt && options.agentType !== 'claude-code') {
    throw new TypeError('A deferred prompt is supported for Claude Code only.');
  }
  const prompt = options.deferredPrompt ?? options.prompt;
  const lobeHubCli =
    runtime.prepareConversationInput &&
    (options.conversation ?? !!options.env?.LOBEHUB_TOPIC_ID) &&
    options.lobeHubCli !== false
      ? await runtime.prepareConversationInput(prompt, {
          extraArgs: options.extraArgs ?? [],
          resumed: Boolean(options.resumeSessionId),
          version: options.commandVersion,
        })
      : { args: [], prompt };
  // Before the image downloads start, so a failed write leaves nothing running.
  const systemPrompt =
    options.agentType === 'claude-code'
      ? await prepareClaudeCodeSystemPrompt(options.systemPrompt, options.extraArgs, {
          version: options.commandVersion,
        })
      : undefined;
  const pendingInput = Promise.resolve(lobeHubCli.prompt).then((resolvedPrompt) =>
    buildAgentInput(options.agentType, resolvedPrompt, {
      ...options.inputOptions,
      signal: options.signal ?? options.inputOptions?.signal,
    }),
  );
  // Claude Code reads images inline from its stream-json stdin, so its argv
  // never depends on them (`buildClaudeCompatibleStdin` returns no args).
  // Start it while they download: it runs its SessionStart hooks and loads
  // its config meanwhile, and prints `system:init` only once it has read the
  // first message anyway. On a dispatched run, fetching one screenshot (~2s)
  // used to finish before a ~2.5s Claude Code boot could start.
  const promptPlan: CliInputPlan =
    options.agentType === 'claude-code'
      ? { args: [], stdin: pendingInput.then((plan) => plan.stdin) }
      : await pendingInput;
  // Mark it handled now: it can settle before `spawnCliAgent` awaits it.
  void Promise.resolve(promptPlan.stdin).catch(() => {});
  const inputPlan = {
    ...promptPlan,
    args: [...lobeHubCli.args, ...(systemPrompt?.args ?? []), ...promptPlan.args],
  };
  const childEnv: NodeJS.ProcessEnv = getHeterogeneousAgentSpawnEnv(
    options.agentType,
    options.env,
    process.env,
  );
  // The host waits for MCP servers itself (see `mcpStartupWait`), so Claude
  // Code must not hold the first model call as well. An explicit agent env wins.
  if (
    options.agentType === 'claude-code' &&
    options.liveInput &&
    options.mcpStartupWait &&
    options.env?.MCP_CONNECTION_NONBLOCKING === undefined
  ) {
    childEnv.MCP_CONNECTION_NONBLOCKING = 'true';
  }
  // Codex builds each shell command's env from `[shell_environment_policy]`,
  // not from its own process env, so a user's `inherit = "core"` strips the
  // run context `lh` needs. Forward it as `shell_environment_policy.set.*`
  // overrides; the JWT travels as a 0600 file path, never in argv.
  let codexJwtFile: CodexJwtFile | undefined;
  try {
    codexJwtFile =
      options.agentType === 'codex' && childEnv.LOBEHUB_JWT
        ? await createCodexJwtFile(childEnv.LOBEHUB_JWT)
        : undefined;
    const handle = await spawnCliAgent(options, command, cwd, inputPlan, childEnv, codexJwtFile);
    if (systemPrompt) void handle.exit.then(systemPrompt.cleanup, systemPrompt.cleanup);
    return handle;
  } catch (error) {
    await Promise.all([codexJwtFile?.cleanup(), systemPrompt?.cleanup()]);
    throw error;
  }
};

const anySignal = (...signals: (AbortSignal | undefined)[]): AbortSignal | undefined => {
  const present = signals.filter((signal): signal is AbortSignal => !!signal);
  return present.length > 1 ? AbortSignal.any(present) : present[0];
};

/** {@link AgentInputPlan} whose stdin may still be downloading its images. */
interface CliInputPlan {
  args: string[];
  stdin: Promise<string> | string;
}

/** One-shot JSONL CLI spawn; `spawnAgent` owns the Codex JWT file around it. */
const spawnCliAgent = async (
  options: SpawnAgentOptions,
  command: string,
  cwd: string,
  inputPlan: CliInputPlan,
  childEnv: NodeJS.ProcessEnv,
  codexJwtFile: CodexJwtFile | undefined,
): Promise<SpawnAgentHandle> => {
  const claudeLiveInput =
    getHarnessRuntime(options.agentType).supportsLiveInput === true && options.liveInput === true;
  // Prompts need someone to answer them: the live stdin and a card bridge.
  // Without, a picked mode still applies and fails closed (never bypass).
  const permissionMode = options.agentType === 'claude-code' ? options.permissionMode : undefined;
  const permissionPrompts = claudeLiveInput && !!options.askUserBridge;
  const args = getHarnessArgsBuilder(options.agentType)({
    configArgs:
      options.agentType === 'codex'
        ? [...buildCodexLobeHubContextArgs(childEnv), ...(codexJwtFile?.args ?? [])]
        : undefined,
    cwd,
    extraArgs: options.extraArgs ?? [],
    includePartialMessages: options.includePartialMessages ?? false,
    inputArgs: inputPlan.args,
    liveInput: claudeLiveInput,
    permissionMode,
    permissionPrompts,
    resumeSessionId: options.resumeSessionId,
  });
  const initialModel =
    options.agentType === 'codex'
      ? (await resolveCodexInitialModel({ args, env: childEnv }))?.model
      : undefined;
  const resumedCodexSession =
    options.agentType === 'codex' && options.resumeSessionId
      ? await readCodexSessionModel(options.resumeSessionId, { env: childEnv })
      : undefined;
  const initialCumulativeUsage = resumedCodexSession?.cumulativeUsage;
  const initialSessionCostUsd =
    options.agentType === 'claude-code' && options.resumeSessionId
      ? await readClaudeCodeSessionCost({
          configDir: childEnv.CLAUDE_CONFIG_DIR,
          cwd,
          // Resolve from the child's environment: an overridden HOME moves the
          // transcript the CLI resumes from.
          home: childEnv.HOME,
          sessionId: options.resumeSessionId,
        })
      : undefined;

  const cliSpawnPlan = await resolveCliSpawnPlan(command, args, childEnv);
  const detached = platform() !== 'win32' && (options.detached ?? true);
  const startedAt = Date.now();
  const proc = spawnManaged(cliSpawnPlan.command, cliSpawnPlan.args, {
    cwd,
    detached,
    env: cliSpawnPlan.env ?? childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const claudeLive =
    claudeLiveInput && proc.stdin ? new ClaudeCodeLiveInput(proc.stdin) : undefined;

  const pipeline = new AgentStreamPipeline({
    // A live session can run more turns after its first `result`, so the
    // runtime ends once, at process exit.
    adapter: claudeLive
      ? new ClaudeCodeAdapter({
          runtimeEndStrategy: 'on-transport-close',
          signalBackgroundTaskCompletion: true,
        })
      : undefined,
    agentType: options.agentType,
    cwd,
    env: childEnv,
    initialCumulativeUsage,
    initialModel,
    initialSessionCostUsd,
    operationId: options.operationId,
    startedAt,
    uploadImage: options.uploadImage,
  });
  const stdout = proc.stdout!;
  // The caller only gets stderr once the images are in (see the wait below),
  // and Node drains a child's unread stdio when it exits. Read it into a
  // buffer from the start, so a process that exits first still reports why
  // and still ends the stream the caller waits on.
  const stderr = pipeStreams(proc.stderr!, new PassThrough(), () => {
    // A read error reaches the caller as an `error` on the returned stream.
  });

  // Buffer of events ready to be consumed by the AsyncIterable below. The
  // generator and the stdout listeners coordinate through this single queue +
  // wakeup promise — keeps backpressure simple and avoids a third-party
  // dependency.
  const queue: AgentStreamEvent[] = [];
  let killedByUs = false;
  let sawErrorEvent = false;
  let streamEnded = false;
  let streamError: Error | undefined;
  let wakeup: (() => void) | undefined;

  const wake = () => {
    if (wakeup) {
      const w = wakeup;
      wakeup = undefined;
      w();
    }
  };

  const failStream = (err: Error) => {
    streamError = err;
    streamEnded = true;
    wake();
  };

  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      proc.on('exit', (code, signal) => resolve({ code, signal }));
      proc.on('error', (err) => {
        failStream(err);
        reject(err);
      });
    },
  );
  if (codexJwtFile) {
    const removeJwtFile = () => codexJwtFile.cleanup();
    void exit.then(removeJwtFile, removeJwtFile);
  }

  // A bypass pick launches without prompts (`buildClaudeCodePermissionArgs`).
  if (claudeLive) guardPromptlessModeSwitches(claudeLive, permissionMode);
  if (claudeLive && permissionMode && permissionPrompts && options.askUserBridge) {
    const bridge = options.askUserBridge;
    const isRoot = isRunningAsRoot();
    const ask = askThroughBridge(bridge);
    attachClaudeCodePermissionResponder(claudeLive, {
      ask: options.denyToolPermissions ? denyToolPermissions(ask) : ask,
      cancel: (toolCallId) => bridge.cancel(toolCallId, 'session_ended'),
      isRoot,
    });
    const reporter = new PermissionModeReporter(
      options.operationId,
      resolveClaudeCodePermissionMode(permissionMode, isRoot).fallback,
    );
    // A mid-run switch: report against the pick (root takes acceptEdits for bypass).
    claudeLive.onControlRequestSent((request, meta) => {
      const requestedMode = meta?.requestedMode;
      if (request.subtype === 'set_permission_mode' && isHeteroPermissionMode(requestedMode)) {
        reporter.requested(requestedMode, isRoot);
      }
    });
    claudeLive.subscribe((message) => {
      const event = reporter.observe(message);
      if (!event) return;
      queue.push(event);
      wake();
    });
  }
  // ALL pipeline work — push / flush — runs through this single chain so:
  //   1. multiple `'data'` chunks process in arrival order, even when an
  //      earlier `pipeline.push()` is still awaiting the Codex tracker's FS
  //      reads (without the chain, push #2 can resolve before push #1 and
  //      events come out of order)
  //   2. `'end'`'s flush always runs AFTER every queued push has drained, so
  //      `streamEnded` is never flipped while earlier chunks still have events
  //      to deliver — otherwise the async iterator could return `done: true`
  //      before late events were queued (event loss).
  let pipelineQueue: Promise<void> = Promise.resolve();

  const enqueuePush = (chunk: Buffer) => {
    pipelineQueue = pipelineQueue.then(async () => {
      try {
        const events = await pipeline.push(chunk);
        sawErrorEvent ||= events.some((event) => event.type === 'error');
        for (const event of events) queue.push(event);
        wake();
      } catch (err) {
        streamError = err instanceof Error ? err : new Error(String(err));
        streamEnded = true;
        wake();
      }
    });
  };

  const enqueueFlush = () => {
    pipelineQueue = pipelineQueue.then(async () => {
      try {
        const events = await pipeline.flush();
        claudeLive?.finish();
        const { code, signal } = await exit;
        if (code === 0 && !killedByUs) events.push(...pipeline.validateCompletion());
        sawErrorEvent ||= events.some((event) => event.type === 'error');
        for (const event of events) queue.push(event);
        const liveEnd = claudeLive
          ? resolveClaudeCodeLiveRuntimeEnd(claudeLive.lastTurn, {
              code,
              killedByHost: killedByUs,
              sawError: sawErrorEvent,
              signal,
            })
          : undefined;
        if (liveEnd) for (const event of pipeline.completeRuntime(liveEnd)) queue.push(event);
        // Kimi Code reports usage only via its on-disk session wire log, so
        // it can only be collected now that the process has exited. The hook
        // is a no-op for every other agent type.
        for (const event of await pipeline.collectPostRunUsage({ env: childEnv })) {
          queue.push(event);
        }
      } catch (err) {
        streamError = err instanceof Error ? err : new Error(String(err));
      } finally {
        streamEnded = true;
        wake();
      }
    });
  };

  // The MCP wait asks Claude Code for `mcp_status`, whose answer carries each
  // server's config with its API keys: keep those out of the raw dump.
  const rawTee =
    options.onRawStdout && claudeLive && options.mcpStartupWait
      ? createMcpStatusRedactingTee(options.onRawStdout)
      : options.onRawStdout;
  stdout.on('data', (chunk: Buffer) => {
    // Tee the raw bytes first so the dump captures exactly what CC emitted,
    // independent of how the adapter later parses it. Best-effort: a throwing
    // sink must not break the stream, so guard it.
    if (rawTee) {
      try {
        rawTee(chunk);
      } catch {
        // raw dump is diagnostic-only; never let it disrupt the run
      }
    }
    claudeLive?.observe(chunk);
    enqueuePush(chunk);
  });
  stdout.on('end', enqueueFlush);
  stdout.on('error', (err) => {
    // Append onto the same chain so the error is surfaced strictly after any
    // in-flight push finishes — late events still get a chance to land before
    // the iterator throws.
    pipelineQueue = pipelineQueue.then(() => {
      streamError = err;
      streamEnded = true;
      wake();
    });
  });

  // Wait for the images only now that stdout is read: when the child exits,
  // Node drains its unread stdio, so output (and the `end` that finishes
  // `events`) the listeners above were not there for is gone.
  // Starts with the process, alongside the image download. The first message
  // waits for both, but the handle is returned once the images are in, so the
  // host can steer the run (skip the wait, cancel it) meanwhile.
  const mcpSkip = new AbortController();
  let mcpHolding = false;
  // Progress is reported only once there is a message to hold: before that no
  // one reads the events, and a prewarmed process can poll for a minute.
  let promptArrivedAt: number | undefined;
  let latestMcpServers: ClaudeCodeMcpStartupResult['servers'] = [];
  let mcpSettled = false;
  const mcpWait =
    claudeLive && options.mcpStartupWait
      ? waitForClaudeCodeMcpStartup({
          expectClaudeAiConnectors: options.mcpStartupWait.expectClaudeAiConnectors,
          onProgress: (servers) => {
            latestMcpServers = servers;
            if (promptArrivedAt !== undefined) {
              queue.push(buildMcpStartupEvent(options.operationId, { servers, state: 'waiting' }));
              wake();
            }
            options.mcpStartupWait?.onProgress?.(servers);
          },
          sendControlRequest: (request) => claudeLive.sendControlRequest(request),
          signal: anySignal(mcpSkip.signal, options.mcpStartupWait.skipSignal, options.signal),
          startedAt,
          // The wait is advisory: a failed poll (stdin gone mid-write) must
          // still release the held message rather than strand it.
        }).catch((): ClaudeCodeMcpStartupResult => ({
          outcome: 'unsupported',
          servers: [],
          waitedMs: Date.now() - startedAt,
        }))
      : undefined;
  if (mcpWait) {
    mcpHolding = true;
    void mcpWait.then(() => {
      mcpSettled = true;
    });
  }
  let stdinPayload: string | undefined;
  try {
    // Stop waiting for the images once the process is gone: on a connected
    // device the wrapper's process group delivers a cancel straight to it,
    // and the caller must see that exit now, not when the download ends.
    stdinPayload = await Promise.race([
      inputPlan.stdin,
      exit.then(
        () => undefined,
        () => undefined,
      ),
      // A cancel must not wait for a stuck download: it fails this start-up.
      new Promise<never>((_, reject) => {
        const { signal } = options;
        if (!signal) return;
        const fail = () => reject(signal.reason ?? new Error('Agent start-up aborted'));
        if (signal.aborted) fail();
        else signal.addEventListener('abort', fail, { once: true });
      }),
    ]);
    // The prompt can land in the same tick as the cancel; the race above
    // would then have picked the prompt.
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('Agent start-up aborted');
  } catch (error) {
    // An image never downloaded: stop the process started for it, then fail
    // from `spawnAgent` exactly as when the download ran before the spawn.
    killedByUs = true;
    mcpHolding = false;
    mcpSkip.abort();
    claudeLive?.close();
    await stopStartedProcess(proc, exit, detached);
    throw error;
  }
  if (stdinPayload === undefined) {
    // Exited before its input was ready; the handle reports how. Nothing is
    // held any more, so stop polling and let follow-ups through.
    mcpHolding = false;
    mcpSkip.abort();
  } else if (claudeLive && mcpWait) {
    const payload = stdinPayload;
    const arrivedAt = Date.now();
    promptArrivedAt = arrivedAt;
    // Show the hold (and its skip) as soon as there is a message to hold:
    // Claude Code answers its first `mcp_status` only after it booted, and an
    // empty list never counts as progress. A prewarmed process may be done.
    if (!mcpSettled) {
      queue.push(
        buildMcpStartupEvent(options.operationId, { servers: latestMcpServers, state: 'waiting' }),
      );
    }
    void mcpWait.then((result) => {
      mcpHolding = false;
      queue.push(
        buildMcpStartupEvent(options.operationId, {
          outcome: result.outcome,
          servers: result.servers,
          state: 'done',
          // How long the message was held, not how long the servers took.
          waitedMs: Math.max(0, Date.now() - arrivedAt),
        }),
      );
      wake();
      try {
        options.mcpStartupWait?.onSettled?.(result);
      } catch {
        // An observer must not keep the first message from going out.
      }
      // A no-op once the process is gone (cancelled while waiting).
      claudeLive.send(payload);
    });
  } else if (claudeLive) {
    claudeLive.send(stdinPayload);
  } else if (proc.stdin) {
    const { stdin } = proc;
    // The child may close its stdin before reading the prompt (it crashed, or
    // was killed by the process group); an unhandled EPIPE `error` event would
    // take the whole wrapper down. The exit status already tells the story.
    stdin.on('error', () => {});
    if (!stdin.destroyed && !stdin.writableEnded) stdin.write(stdinPayload, () => stdin.end());
  }

  const events: AsyncIterable<AgentStreamEvent> = {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<AgentStreamEvent>> {
          while (true) {
            if (queue.length > 0) {
              return { done: false, value: queue.shift()! };
            }
            if (streamError) throw streamError;
            if (streamEnded) return { done: true, value: undefined };
            await new Promise<void>((res) => {
              wakeup = res;
            });
          }
        },
      };
    },
  };

  return {
    events,
    exit:
      options.agentType === 'opencode'
        ? exit.then(async (status) => {
            if (status.code !== 1 || status.signal || killedByUs) return status;
            try {
              await finished(stdout, { cleanup: true, writable: false });
              await pipelineQueue;
              if (!streamError && !killedByUs) {
                return { ...status, code: pipeline.resolveExitCode(status.code) };
              }
            } catch {
              // A broken stdout stream cannot establish a completed reply.
            }
            return status;
          })
        : exit,
    ...(claudeLive && {
      interruptTurn: () => claudeLive.interrupt(),
      isMcpStartupPending: () => mcpHolding,
      skipMcpStartup: () => {
        if (!mcpHolding) return false;
        mcpSkip.abort();
        return true;
      },
      sendControlRequest: (request: ClaudeCodeControlRequest) =>
        claudeLive.sendControlRequest(request),
      sendUserMessage: async (prompt: AgentPromptInput, sendOptions?: { uuid?: string }) => {
        if (!claudeLive.isOpen) return false;
        const plan = await buildAgentInput('claude-code', prompt, options.inputOptions);
        return claudeLive.send(plan.stdin, sendOptions?.uuid);
      },
      // Uploaded images go in as image blocks of the same stream-json message.
      supportsSteerImageAttachments: true as const,
    }),
    kill: (signal: NodeJS.Signals = 'SIGINT') => {
      killedByUs = true;
      claudeLive?.close();
      killProcessTree(proc, signal, detached);
    },
    pid: proc.pid,
    get sessionId() {
      return pipeline.sessionId;
    },
    stderr,
  };
};

export { spawnTraeAcpAgent } from '../core/acp/spawnAgent';
