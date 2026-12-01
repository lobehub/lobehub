/**
 * Contract between a dispatcher and a prewarmed `lh hetero exec --prewarm`
 * wrapper. A prewarmed wrapper starts Claude Code before anyone sends a
 * message, so it has no run identity yet: the dispatcher hands it over on the
 * wrapper's stdin when the message is sent ("claim"), and the wrapper writes it
 * where the agent's own `lh` commands read it.
 */

/** How long a prewarmed wrapper waits for its claim before it exits by itself. */
export const HETERO_PREWARM_TTL_MS = 60_000;

/**
 * Env of a prewarmed agent naming the 0600 file its run identity is written to
 * at claim. `lh` reads it at start-up and fills only keys its env leaves unset.
 */
export const RUN_CONTEXT_FILE_ENV = 'LOBEHUB_RUN_CONTEXT_FILE';

/**
 * Keys a run-context file may set: the non-secret run identity. The JWT travels
 * separately, in the `LOBEHUB_JWT_FILE` the wrapper keeps current on renewal.
 */
export const RUN_CONTEXT_ENV_KEYS = [
  'LOBEHUB_AGENT_ID',
  'LOBEHUB_ASSISTANT_MESSAGE_ID',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_SERVER',
  'LOBEHUB_TOPIC_ID',
  'LOBEHUB_WORKSPACE_ID',
] as const;

/** The run a prewarmed wrapper is claimed for: what a cold spawn gets as env and argv. */
export interface HeteroPrewarmIdentity {
  agentId?: string;
  assistantMessageId?: string;
  jwt: string;
  operationId: string;
  serverUrl: string;
  topicId: string;
  workspaceId?: string;
}

/**
 * One JSON line on a prewarmed wrapper's stdin.
 *
 * - `init` is always the first line, written at spawn: launch settings too
 *   large or private for argv. The wrapper starts Claude Code only after it.
 * - `keepalive` restarts its wait for a claim.
 * - `claim` hands over the run; the dispatcher then ends stdin. `input` is the
 *   payload a cold spawn reads from `--input-json -`.
 *
 * Stdin ending without a claim (the dispatcher died or dropped the spare) makes
 * the wrapper stop its agent and exit, as does the wait running out.
 */
export type HeteroPrewarmStdinMessage =
  | {
      /** The agent's core instruction, appended to Claude Code's system prompt at launch. */
      systemPrompt?: string;
      type: 'init';
    }
  | { type: 'keepalive' }
  | { identity: HeteroPrewarmIdentity; input: unknown; type: 'claim' };

/** The run identity as the env keys a cold spawn sets them under. */
export const runContextEnvFromIdentity = (
  identity: Omit<HeteroPrewarmIdentity, 'jwt'>,
): Partial<Record<(typeof RUN_CONTEXT_ENV_KEYS)[number], string>> => ({
  ...(identity.agentId ? { LOBEHUB_AGENT_ID: identity.agentId } : {}),
  ...(identity.assistantMessageId
    ? { LOBEHUB_ASSISTANT_MESSAGE_ID: identity.assistantMessageId }
    : {}),
  LOBEHUB_OPERATION_ID: identity.operationId,
  LOBEHUB_SERVER: identity.serverUrl,
  LOBEHUB_TOPIC_ID: identity.topicId,
  ...(identity.workspaceId ? { LOBEHUB_WORKSPACE_ID: identity.workspaceId } : {}),
});

/**
 * Hard cap on a prewarmed wrapper's life, keepalives included: a composer left
 * open with someone typing must not keep a stale Claude Code running.
 */
export const HETERO_PREWARM_MAX_LIFETIME_MS = 5 * 60_000;

/**
 * The line a prewarmed wrapper prints on stdout once a claim bound the run's
 * identity. The dispatcher acknowledges the run only after reading it; without
 * it the spare is killed and the run spawned cold.
 */
export const HETERO_PREWARM_CLAIM_READY_LINE = '{"type":"lobehub_prewarm_claim_ready"}';

/** Device RPC `prewarmHeteroAgent`: what the server knows about the next run. */
export interface PrewarmHeteroAgentParams {
  agentId: string;
  agentType: string;
  /** Claude Code permission mode the next dispatch will carry. */
  permissionMode?: string;
  /** Session the next dispatch will resume; absent for a new conversation. */
  resumeSessionId?: string;
  /** The conversation being typed in; absent for a new one. */
  topicId?: string;
}

export interface PrewarmHeteroAgentResult {
  /** Why nothing was started, for logs. */
  reason?: string;
  /** `started` a new spare, `kept` one alive, or `skipped`. */
  status: 'kept' | 'skipped' | 'started';
}
