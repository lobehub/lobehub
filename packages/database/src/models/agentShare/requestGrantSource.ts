import type { AgentShareGrantSource } from '@lobechat/types';

type RequestGrantSource = Extract<AgentShareGrantSource, { type: 'request' }>;

/**
 * The source an approval writes over the person's live grant. A card grant it takes over stays on
 * it (`card`), carried from one approval to the next, so revoking the request gives it back.
 */
export const takeOverGrantSource = (
  source: RequestGrantSource,
  live: AgentShareGrantSource | undefined,
): RequestGrantSource => {
  const card = live?.type === 'card' ? live : live?.type === 'request' ? live.card : undefined;
  return card ? { ...source, card } : source;
};

/**
 * What revoking the request a live grant rests on leaves of it: another approval of the person's
 * still standing (`next`) takes it over, keeping the card; otherwise the card grant the request
 * took over comes back; otherwise it is withdrawn.
 */
export const grantSourceAfterRevoke = (
  live: AgentShareGrantSource,
  next: { channelId: string; grantId: string } | undefined,
):
  | { outcome: 'card_restored' | 'handed_over'; source: AgentShareGrantSource }
  | { outcome: 'withdrawn' } => {
  const card = live.type === 'request' ? live.card : undefined;
  if (next)
    return {
      outcome: 'handed_over',
      source: { ...(card ? { card } : {}), ...next, type: 'request' },
    };
  if (card) return { outcome: 'card_restored', source: card };
  return { outcome: 'withdrawn' };
};
