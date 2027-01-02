import type { UIChatMessage } from '@lobechat/types';

import { isLocalOnlyMessage } from '@/store/chat/utils/localMessages';

import type { SteerContinuation } from '../../store/slices/data/steerChains';
import { collectSteerChains, isTurnHost } from '../../store/slices/data/steerChains';

export interface ChatRow {
  continuations?: SteerContinuation[];
  id: string;
  pendingSteerId?: string;
}

export const buildChatRows = (messages: UIChatMessage[]): ChatRow[] => {
  const { byHost, hostOf } = collectSteerChains(messages);
  const rows: ChatRow[] = [];

  for (const message of messages) {
    if (hostOf.has(message.id)) continue;
    // The preview arrives before cancellation finishes. Keep the same virtual
    // row until the next assistant takes it into the continuation chain.
    if (
      message === messages.at(-1) &&
      message.role === 'user' &&
      message.metadata?.steer &&
      isLocalOnlyMessage(message) &&
      isTurnHost(messages.at(-2)) &&
      rows.length
    ) {
      rows.at(-1)!.pendingSteerId = message.id;
      continue;
    }
    const chain = byHost.get(message.id);
    rows.push(chain ? { continuations: chain.continuations, id: message.id } : { id: message.id });
  }

  return rows;
};
