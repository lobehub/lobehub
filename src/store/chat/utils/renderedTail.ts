import type { UIChatMessage } from '@lobechat/types';

import { isLocalOnlyMessage } from './localMessages';

/**
 * The message a new turn answers. Historical callback/tool sibling forks are
 * rendered with the recovered taskCallback card as supplemental history. It is
 * not the active conversational tail: using it lets `findLastMessageId` descend
 * into the callback's inactive assistant branch, so the next user message is
 * persisted there and disappears from the main flow after reconciliation.
 * An unpersisted local-only notification cannot be answered either.
 */
export function renderedTail(messages: readonly UIChatMessage[]) {
  return messages.findLast((row) => row.role !== 'taskCallback' && !isLocalOnlyMessage(row));
}
