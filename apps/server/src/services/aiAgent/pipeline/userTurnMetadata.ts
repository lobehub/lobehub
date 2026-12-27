import type {
  AgentSenderMetadata,
  ComposerUserMessageMetadata,
  SentAtMetadata,
  SourceDeviceMetadata,
} from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';

import type { InternalExecAgentParams } from '../types';

export interface UserTurnMetadataInput {
  agentSender?: AgentSenderMetadata;
  appContext?: InternalExecAgentParams['appContext'];
  botSender?: InternalExecAgentParams['botSender'];
  /** What the composer authored for this message (attached content, …). */
  composerMetadata?: ComposerUserMessageMetadata;
  externalOrigin?: InternalExecAgentParams['externalOrigin'];
  hasMentionedAgents?: boolean;
  selectedSkillIds?: string[];
  selectedToolIds?: string[];
  /** When the user sent the message, in their timezone (`resolveSentAt`). */
  sentAt?: SentAtMetadata;
  /** The sender's verified device (`resolveSourceDevice`). */
  sourceDevice?: SourceDeviceMetadata;
  steer?: boolean;
  /** The running operation a steered message joins; none when it starts its own turn. */
  steerOperationId?: string;
  trigger?: string;
}

/**
 * Metadata persisted on the user message a send creates, derived from the
 * request. Each field is present only when the request carries it, so an
 * ordinary chat turn stores no more than `trigger`.
 */
export const buildUserTurnMetadata = ({
  agentSender,
  appContext,
  botSender,
  composerMetadata,
  externalOrigin,
  hasMentionedAgents,
  selectedSkillIds,
  selectedToolIds,
  sentAt,
  sourceDevice,
  steer,
  steerOperationId,
  trigger,
}: UserTurnMetadataInput) => {
  // Server-owned: only the verified `sourceDevice` and the server's `sentAt`
  // below may set them.
  const {
    sentAt: _clientSentAt,
    sourceDevice: _clientSourceDevice,
    ...composer
  } = (composerMetadata ?? {}) as ComposerUserMessageMetadata & {
    sentAt?: unknown;
    sourceDevice?: unknown;
  };
  const effectiveSelectedToolIds = [
    ...(selectedToolIds ?? []),
    ...(hasMentionedAgents ? ['lobe-agent-management'] : []),
  ];

  return {
    // The composer's own part of the message, validated by
    // `ComposerUserMessageMetadataSchema`. Spread first so every server-derived
    // field below wins over anything a client sent.
    ...composer,
    ...(trigger && Object.values(RequestTrigger).includes(trigger as RequestTrigger)
      ? { trigger: trigger as RequestTrigger }
      : undefined),
    ...(appContext?.conversationAgentId && appContext.scope === 'sub_agent'
      ? { agentDispatch: { kind: 'callAgent' as const, visibility: 'internal' as const } }
      : undefined),
    // An agent → agent turn (a sibling agent calling `lh agent run`). The row is
    // persisted in THIS topic under the human owner, so keep the sending agent
    // alongside — the UI shows it as the author and links back to its topic.
    ...(agentSender ? { agentSender } : undefined),
    // Bot-channel turns are inserted under the OWNER's userId; keep the real
    // platform author alongside so the UI can attribute the bubble correctly.
    ...(botSender ? { botSender } : undefined),
    // A provider event that injected this turn keeps its source on the row.
    ...(externalOrigin ? { externalOrigin } : undefined),
    // The machine the user sent from: `auto` routes to it and the model is
    // told which machine the user is on (`SourceDeviceInjector`).
    ...(sourceDevice ? { sourceDevice } : undefined),
    // When the user sent it: every user message carries a `<sent_at>` tag
    // rendered from this stamp (`SentAtInjector`), the same on every replay.
    ...(sentAt ? { sentAt } : undefined),
    // A message that steered the running turn directly renders as that turn's
    // continuation; the client's optimistic row is replaced by this one. A
    // follow-up that waited in queue starts its own turn and is not marked.
    // One that replaces the turn ("send now") names no operation: other runs of the
    // conversation must not take it for a message that joined them.
    ...(steer ? { steer: true as const, steerOperationId: steerOperationId ?? null } : undefined),
    // Later turns read the selections back from history, so the skills and
    // tools stay injected for the rest of the topic (see
    // `collectSelectedSkillIds` and `collectSelectedToolIds`).
    ...(selectedSkillIds?.length
      ? { selectedSkillIds: [...new Set(selectedSkillIds)] }
      : undefined),
    ...(effectiveSelectedToolIds.length
      ? { selectedToolIds: [...new Set(effectiveSelectedToolIds)] }
      : undefined),
  };
};
