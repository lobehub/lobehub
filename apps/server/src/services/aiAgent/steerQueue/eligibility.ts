import type { QueuedFollowUp } from './index';

/** Only settings that affect whether the current request can accept text.
 * Neither executor needs to reconstruct the other executor's runtime state. */
export interface RunningTurn {
  acceptsArtboardWorks?: boolean;
  acceptsFileWorks?: boolean;
  acceptsImageToolErrorCard?: boolean;
  agentId?: string | null;
  clientProtocol?: number;
  deviceId?: string;
  llmExecutor?: unknown;
  userInterventionConfig?: unknown;
}

/** Key-order-independent form of a settings value, for comparing two of them. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

/** Senders differ in whether they state an empty allow list; the run reads a missing one as empty. */
const approvalOf = (config: unknown): string =>
  canonical(
    config && typeof config === 'object'
      ? { ...config, allowList: (config as { allowList?: unknown }).allowList ?? [] }
      : config,
  );

/**
 * Whether the per-turn settings a follow-up was sent with are the ones the
 * running turn already uses. A joined follow-up only adds a message — it runs
 * on the run's device, executor, protocol and approval settings — so any
 * setting it states must match them; one it leaves out is inherited either
 * way.
 */
const matchesRunningTurnSettings = (
  { externalOrigin, request }: QueuedFollowUp,
  turn: RunningTurn,
): boolean => {
  const runDeviceId = turn.deviceId;
  if (request.deviceId && request.deviceId !== runDeviceId) return false;
  if (request.localDeviceId && request.localDeviceId !== runDeviceId) return false;

  if (request.clientProtocol && request.clientProtocol !== (turn.clientProtocol ?? 1)) {
    return false;
  }
  // What the client can show. An outside event was sent from no client.
  if (!externalOrigin) {
    if (!!request.acceptsArtboardWorks !== !!turn.acceptsArtboardWorks) return false;
    if (!!request.acceptsFileWorks !== !!turn.acceptsFileWorks) return false;
    if (!!request.acceptsImageToolErrorCard !== !!turn.acceptsImageToolErrorCard) return false;
  }

  if (request.llmExecutor) {
    // `channelOperationId` is server-set on the run's executor, never sent by a client.
    const { channelOperationId: _channel, ...runExecutor } = (turn.llmExecutor ?? {}) as Record<
      string,
      unknown
    >;
    if (canonical(request.llmExecutor) !== canonical(runExecutor)) return false;
  }

  return (
    !request.userInterventionConfig ||
    approvalOf(request.userInterventionConfig) === approvalOf(turn.userInterventionConfig)
  );
};

/**
 * Whether a follow-up can join the run that is already going: plain text for
 * the same agent, sent with the turn settings the run already has. Anything
 * that needs a turn configured for it — attachments, attached selections, tool or skill selections,
 * @-mentions, another agent, a different device, executor, protocol or approval
 * setting — waits for the hand-back and starts as the next turn instead.
 */
export const canJoinTurn = (entry: QueuedFollowUp, turn: RunningTurn): boolean => {
  const { request } = entry;
  if (!request.prompt.trim()) return false;
  if (request.fileIds?.length) return false;
  // Attached content is injected per user message; a steer message joins a
  // turn whose context is already built.
  if (request.userMessage?.metadata) return false;
  if (request.selectedToolIds?.length || request.selectedSkillIds?.length) return false;
  if (request.mentionedAgents?.length) return false;

  const runAgentId = turn.agentId;
  if (!request.agentId || !runAgentId || request.agentId !== runAgentId) return false;
  if (entry.subAgentSteer) return true;

  return matchesRunningTurnSettings(entry, turn);
};
