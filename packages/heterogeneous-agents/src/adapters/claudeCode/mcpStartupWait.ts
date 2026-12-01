import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import type {
  ClaudeCodeControlRequest,
  ClaudeCodeControlRequestHandle,
  ClaudeCodeControlResponse,
} from './liveInput';

/**
 * One MCP server as Claude Code's `mcp_status` control request reports it,
 * reduced to what may leave the device.
 *
 * The raw entry also carries the server's `config`, whose `headers` / `env`
 * hold the user's API keys, so only these fields are ever read.
 */
export interface ClaudeCodeMcpServerState {
  name: string;
  /** `claudeai` for claude.ai connectors; `user`, `project`, `local`, `dynamic`… otherwise. */
  scope?: string;
  /** `pending`, `connected`, `failed`, `needs-auth`, `disabled`. */
  status: string;
}

/** How the wait for Claude Code's MCP servers ended. */
export type ClaudeCodeMcpStartupOutcome =
  /** Every server finished connecting (or failed, or needs sign-in). */
  | 'settled'
  /** {@link WaitForClaudeCodeMcpStartupOptions.maxWaitMs} passed first. */
  | 'timeout'
  /** The host stopped the wait (the user skipped it, or cancelled the run). */
  | 'skipped'
  /** Claude Code never answered `mcp_status` with a server list (old build, or it exited). */
  | 'unsupported';

export interface ClaudeCodeMcpStartupResult {
  outcome: ClaudeCodeMcpStartupOutcome;
  /** The last server list Claude Code reported; empty when it never answered. */
  servers: ClaudeCodeMcpServerState[];
  waitedMs: number;
}

/** `step_complete` phase reporting the wait; advisory, so consumers that do not know it ignore it. */
export const MCP_STARTUP_PHASE = 'mcp_startup';

export interface McpStartupEventData {
  /** Set once the wait ended. */
  outcome?: ClaudeCodeMcpStartupOutcome;
  phase: typeof MCP_STARTUP_PHASE;
  servers: ClaudeCodeMcpServerState[];
  /** `waiting` while the first message is held; `done` once it went out. */
  state: 'done' | 'waiting';
  waitedMs?: number;
}

export const buildMcpStartupEvent = (
  operationId: string,
  data: Omit<McpStartupEventData, 'phase'>,
): AgentStreamEvent => ({
  data: { ...data, phase: MCP_STARTUP_PHASE } satisfies McpStartupEventData,
  operationId,
  stepIndex: 0,
  timestamp: Date.now(),
  type: 'step_complete',
});

/**
 * claude.ai connectors join `mcp_status` only after Claude Code fetched their
 * list from claude.ai (about 1.7s after start, measured on 2.1.332), so an
 * early answer can show every server settled while connectors are still on
 * the way. Without knowing whether this device has connectors, the wait does
 * not end before this point unless one already showed up.
 */
export const MCP_STARTUP_DISCOVERY_MS = 3000;

/** Upper bound on the whole wait, measured from the process start. */
export const MCP_STARTUP_MAX_WAIT_MS = 10_000;

const POLL_INTERVAL_MS = 250;

const CLAUDE_AI_SCOPE = 'claudeai';

/** Pick the shareable fields out of an `mcp_status` answer; undefined when it has no list. */
export const parseMcpStatusResponse = (
  response: ClaudeCodeControlResponse,
): ClaudeCodeMcpServerState[] | undefined => {
  if (response.subtype !== 'success') return;
  const servers = (response.response as { mcpServers?: unknown } | undefined)?.mcpServers;
  if (!Array.isArray(servers)) return;

  return servers.flatMap((server) => {
    if (!server || typeof server !== 'object') return [];
    const { name, scope, status } = server as Record<string, unknown>;
    if (typeof name !== 'string' || typeof status !== 'string') return [];
    return [{ name, status, ...(typeof scope === 'string' && { scope }) }];
  });
};

export const hasClaudeAiConnectors = (servers: ClaudeCodeMcpServerState[]): boolean =>
  servers.some((server) => server.scope === CLAUDE_AI_SCOPE);

/**
 * Whether the first message can go out: no server is still connecting, and
 * the claude.ai connector list had its chance to arrive.
 *
 * @param expectClaudeAiConnectors what the last run on this device saw;
 *   undefined when there was none
 */
export const isMcpStartupSettled = ({
  elapsedMs,
  expectClaudeAiConnectors,
  servers,
}: {
  elapsedMs: number;
  expectClaudeAiConnectors?: boolean;
  servers: ClaudeCodeMcpServerState[];
}): boolean => {
  if (servers.some((server) => server.status === 'pending')) return false;
  if (hasClaudeAiConnectors(servers)) return true;
  if (expectClaudeAiConnectors === undefined) return elapsedMs >= MCP_STARTUP_DISCOVERY_MS;
  return !expectClaudeAiConnectors;
};

export interface WaitForClaudeCodeMcpStartupOptions {
  expectClaudeAiConnectors?: boolean;
  maxWaitMs?: number;
  now?: () => number;
  /** Called with each server list that differs from the previous one. */
  onProgress?: (servers: ClaudeCodeMcpServerState[]) => void;
  pollIntervalMs?: number;
  sendControlRequest: (
    request: ClaudeCodeControlRequest,
  ) => ClaudeCodeControlRequestHandle | undefined;
  /** Ends the wait as `skipped`. */
  signal?: AbortSignal;
  /** When the Claude Code process started; the time limits count from here. */
  startedAt: number;
}

const sameServers = (a: ClaudeCodeMcpServerState[], b: ClaudeCodeMcpServerState[]) =>
  a.length === b.length &&
  a.every((server, i) => server.name === b[i].name && server.status === b[i].status);

/**
 * Hold Claude Code's first message until its MCP servers have connected.
 *
 * A host that uses this starts Claude Code with `MCP_CONNECTION_NONBLOCKING=true`
 * (`spawnAgent` overrides the `false` preset for `mcpStartupWait`), so it would
 * call the model as soon as the message arrives, before claude.ai connectors
 * connect; a reply that calls no tool then never sees them. The host polls
 * `mcp_status` instead and sends the message once {@link isMcpStartupSettled}
 * holds, reporting each server's state on the way so the user sees what the
 * run waits for and can skip it.
 */
export const waitForClaudeCodeMcpStartup = async ({
  expectClaudeAiConnectors,
  maxWaitMs = MCP_STARTUP_MAX_WAIT_MS,
  now = Date.now,
  onProgress,
  pollIntervalMs = POLL_INTERVAL_MS,
  sendControlRequest,
  signal,
  startedAt,
}: WaitForClaudeCodeMcpStartupOptions): Promise<ClaudeCodeMcpStartupResult> => {
  let servers: ClaudeCodeMcpServerState[] = [];
  let answered = false;
  const result = (outcome: ClaudeCodeMcpStartupOutcome): ClaudeCodeMcpStartupResult => ({
    outcome,
    servers,
    waitedMs: Math.max(0, now() - startedAt),
  });

  let abortWait: (() => void) | undefined;
  const aborted = new Promise<'aborted'>((resolve) => {
    if (!signal) return;
    abortWait = () => resolve('aborted');
    if (signal.aborted) resolve('aborted');
    else signal.addEventListener('abort', abortWait, { once: true });
  });
  const deadline = () =>
    new Promise<'deadline'>((resolve) => {
      setTimeout(() => resolve('deadline'), Math.max(0, startedAt + maxWaitMs - now())).unref?.();
    });

  try {
    while (true) {
      if (signal?.aborted) return result('skipped');
      if (now() - startedAt >= maxWaitMs) return result(answered ? 'timeout' : 'unsupported');

      const handle = sendControlRequest({ subtype: 'mcp_status' });
      if (!handle) return result('unsupported');

      // Claude Code answers only once it has booted (about 2.4s), and an old
      // build may never answer an unknown subtype: bound each answer by the
      // overall deadline.
      const answer = await Promise.race([handle.response, aborted, deadline()]);
      if (answer === 'aborted') return result('skipped');
      if (answer === 'deadline') return result(answered ? 'timeout' : 'unsupported');

      const next = parseMcpStatusResponse(answer);
      if (!next) return result('unsupported');
      answered = true;
      if (!sameServers(servers, next)) {
        servers = next;
        onProgress?.(servers);
      }
      if (isMcpStartupSettled({ elapsedMs: now() - startedAt, expectClaudeAiConnectors, servers }))
        return result('settled');

      const pause = await Promise.race([
        new Promise<'tick'>((resolve) => setTimeout(() => resolve('tick'), pollIntervalMs)),
        aborted,
      ]);
      if (pause === 'aborted') return result('skipped');
    }
  } finally {
    if (abortWait) signal?.removeEventListener('abort', abortWait);
  }
};

/** Rewrite one stream-json line if it answers `mcp_status`, keeping only the shareable fields. */
const redactMcpStatusLine = (line: string): string => {
  if (!line.includes('"mcpServers"')) return line;
  try {
    const message = JSON.parse(line);
    const inner = message?.response?.response;
    if (message?.type !== 'control_response' || !Array.isArray(inner?.mcpServers)) return line;
    const servers = parseMcpStatusResponse(message.response) ?? [];
    return JSON.stringify({
      ...message,
      response: { ...message.response, response: { ...inner, mcpServers: servers } },
    });
  } catch {
    return line;
  }
};

/**
 * Wrap a raw stdout tee (`--raw-dump`) so the `mcp_status` answers the wait
 * asks for reach it without each server's `config`, whose headers and env
 * carry the user's API keys. Every other line passes through unchanged; lines
 * are re-framed on `\n`, so a chunk boundary inside a line delays that line
 * until its end arrives.
 */
export const createMcpStatusRedactingTee = (
  write: (chunk: Buffer) => void,
): ((chunk: Buffer) => void) => {
  let partial = '';
  return (chunk) => {
    const text = partial + chunk.toString('utf8');
    const end = text.lastIndexOf('\n');
    if (end === -1) {
      partial = text;
      return;
    }
    partial = text.slice(end + 1);
    const lines = text.slice(0, end).split('\n').map(redactMcpStatusLine);
    write(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
  };
};
