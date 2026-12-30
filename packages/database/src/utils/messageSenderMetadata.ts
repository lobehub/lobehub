import type { AgentSenderMetadata, BotSenderMetadata, RequestTrigger } from '@lobechat/types';

/**
 * Minimal subset of `messages.metadata` needed to attribute who sent a user
 * turn in search results and previews without loading heavy usage/context blobs.
 */
export interface CompactMessageSenderMetadata {
  agentSender?: AgentSenderMetadata | null;
  botSender?: BotSenderMetadata | null;
  trigger?: RequestTrigger;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Picks only sender attribution fields (`agentSender`, `botSender`, `trigger`)
 * from a stored `messages.metadata` JSON blob. Returns `null` when none exist.
 */
export const extractMessageSenderMetadata = (raw: unknown): CompactMessageSenderMetadata | null => {
  if (!isRecord(raw)) return null;

  const next: CompactMessageSenderMetadata = {};

  if (isRecord(raw.agentSender)) {
    next.agentSender = raw.agentSender as unknown as AgentSenderMetadata;
  }
  if (isRecord(raw.botSender)) {
    next.botSender = raw.botSender as unknown as BotSenderMetadata;
  }
  if (typeof raw.trigger === 'string' && raw.trigger) {
    next.trigger = raw.trigger as RequestTrigger;
  }

  return Object.keys(next).length > 0 ? next : null;
};
