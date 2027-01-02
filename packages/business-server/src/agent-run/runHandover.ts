import type { LobeChatDatabase } from '@/database/type';
import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';

interface RunHandoverParams {
  db: LobeChatDatabase;
  topicId: string;
  /** Who starts the run; it runs as them. */
  userId: string;
  workspaceId?: string;
}

export interface ClaimRunRetryParams extends RunHandoverParams {
  /** The idempotency key of the start, which a client sends again with the same request. */
  commandId?: string;
  /** The message the run hangs under: the one retried, or the turn it continues. */
  parentMessageId: string;
}

export interface ClaimRunContinuationParams extends RunHandoverParams {
  /** The run that waited for a person, which the new one continues. */
  sourceOperationId: string;
}

/**
 * Something outside the topic that waits for the answer of the run about to start, such as an
 * integration whose own run of the same message failed.
 */
export interface RunHandover {
  /** Attached to the run. */
  hooks: AgentHook[];
  /** Called once the run exists, before its first step. Never throws. */
  onOperationCreated: (operationId: string) => Promise<void>;
  /**
   * Called when the start has settled, always when it failed. Returns why the run must be
   * stopped, when what it was started for no longer waits for it.
   */
  onStartSettled: (result: { success: boolean }) => Promise<{ refused: string } | undefined>;
}

/**
 * Called before a run that retries or continues a message of a topic starts. Throws a `TRPCError`
 * to refuse the start, before anything of it was written.
 */
export async function claimRunRetry(
  _params: ClaimRunRetryParams,
): Promise<RunHandover | undefined> {
  return undefined;
}

/** Called before a run starts that continues one which waited for a person. Never throws. */
export async function claimRunContinuation(
  _params: ClaimRunContinuationParams,
): Promise<RunHandover | undefined> {
  return undefined;
}
