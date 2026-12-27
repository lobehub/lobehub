import { toRecord } from '@lobechat/utils/object';

/**
 * Patterns that indicate a `--resume <sessionId>` run should be retried
 * without `--resume`.  Two classes of failure:
 *   1. Session file missing (sandbox recycled): the container is ephemeral
 *      (~1 h idle TTL), so a new sandbox has an empty `~/.claude/projects/`
 *      and the stored session id is stale.
 *   2. Context overflow (long conversation): the resumed session carries all
 *      accumulated history past the model's context window, so the API rejects
 *      the request right after CC initialises. Starting fresh (no `--resume`)
 *      drops the old history and lets CC respond to the new prompt alone.
 *
 * Checked against `error` stream events (from CC's result event) and, when CC
 * exits without a result event, the accumulated stderr output.
 */
const MISSING_SESSION_PATTERNS = [
  // Session file missing — sandbox was recycled
  /no conversation found/i,
  /session.*not found/i,
  /conversation.*not found/i,
  /resume.*not found/i,
  // Codex reports a missing saved thread (exec and app-server alike) as
  // "thread/resume failed: no rollout found for thread id <id>".
  /no rollout found/i,
  // Claude Code refuses an id that is not one of its own before it looks for the session.
  /--resume requires a valid session id/i,
] as const;

const CONTEXT_OVERFLOW_PATTERNS = [
  // Context overflow — API rejected the resumed session's accumulated history
  /prompt.*too long/i,
  /context.*too long/i,
  /context window.*exceed/i,
  /maximum.*context.*length/i,
] as const;

/**
 * ACP harnesses whose `session/load` missing-session condition is classified
 * structurally by their session/adapter. Generic missing-session regexes must
 * not run on their error messages or stderr because `AcpRpcResponseError`
 * prefixes every RPC failure with `ACP request failed (session/<method>): ...`,
 * causing unrelated `"not found"` errors (e.g. `(session/prompt): Path not found`)
 * to false-match `/session.*not found/i`.
 */
const STRUCTURED_MISSING_SESSION_AGENTS = new Set([
  'antigravity',
  'copilot',
  'cursor',
  'cursor-acp',
  'deepseek-harness',
  'devin',
  'droid',
  'droid-acp',
  'grok-build',
]);

const NON_LOAD_ACP_ERROR_PREFIX = /^ACP request failed \((?!session\/(?:load|resume)\))/i;

/**
 * Whether an event shows the agent already did something. A fresh attempt after
 * that would replay work, so it rules out a retry without `--resume`.
 */
export const isAgentOutputEvent = (event: { type: string }): boolean =>
  event.type === 'stream_chunk' ||
  event.type.startsWith('tool_') ||
  event.type === 'background_task' ||
  event.type === 'agent_intervention_request' ||
  event.type === 'caller_tool_request';

export const shouldRetryWithoutResume = (
  agentType: string,
  text: string,
  data?: Record<string, unknown>,
): boolean => {
  if (CONTEXT_OVERFLOW_PATTERNS.some((p) => p.test(text))) return true;

  const details = toRecord(data?.details);
  if (details?.kind === 'resume_thread_not_found') return true;
  if (
    agentType === 'grok-build' &&
    details?.method === 'session/load' &&
    toRecord(details.data)?.code === 'FS_NOT_FOUND'
  ) {
    return true;
  }

  if (STRUCTURED_MISSING_SESSION_AGENTS.has(agentType)) return false;
  if (
    typeof details?.method === 'string' &&
    details.method !== 'session/load' &&
    details.method !== 'session/resume'
  ) {
    return false;
  }
  if (NON_LOAD_ACP_ERROR_PREFIX.test(text)) return false;

  return MISSING_SESSION_PATTERNS.some((p) => p.test(text));
};
