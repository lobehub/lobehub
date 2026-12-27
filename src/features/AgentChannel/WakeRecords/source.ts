import type {
  BotWakeDecisionItem,
  BotWakeDecisionPage,
  BotWakeSummary,
  BotWakeUserLabel,
  BotWakeUserMark,
  SignalDecisionOutcome,
} from '@lobechat/types';

import { agentBotProviderService } from '@/services/agentBotProvider';

export interface WakeRecordsQuery {
  flaggedOnly?: boolean;
  followupOnly?: boolean;
  limit: number;
  offset: number;
  outcome?: SignalDecisionOutcome;
  unmarkedOnly?: boolean;
}

/** Whose wake decisions the records list, and how to read and mark them. Keep one per `id`. */
export interface WakeRecordsSource {
  /** Text about whoever was judged; without it the records speak of a bot. */
  copy?: { empty: string; intro: string };
  /** An extra filter of this source, sent as `flaggedOnly`. */
  flagged?: { label: string };
  /** Identifies the records in the cache. */
  id: string;
  label: (decisionId: string, label: BotWakeUserLabel | null) => Promise<BotWakeUserMark>;
  list: (query: WakeRecordsQuery) => Promise<BotWakeDecisionPage>;
  /** An in-app link beside each message; without it, a link to the message on its platform. */
  messageLink?: { label: string; url: (item: BotWakeDecisionItem) => string | undefined };
  summary: () => Promise<BotWakeSummary>;
}

/** The records of an IM bot; `botId` is the `agent_bot_providers.id` of a saved one. */
export const botWakeRecordsSource = (botId: string): WakeRecordsSource => ({
  id: botId,
  label: (decisionId, label) =>
    agentBotProviderService.labelWakeDecision({ botId, decisionId, label }),
  list: ({ flaggedOnly: _flaggedOnly, ...query }) =>
    agentBotProviderService.listWakeDecisions({ botId, ...query }),
  summary: () => agentBotProviderService.getWakeSummary(botId),
});
