import type { OwnerChannelReportResult, WebhookChannelReportResult } from '@lobechat/types';

import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';

/**
 * After a finished run's answer was handed to a Channel: the user reads it there, so the run's own
 * topic is not unread as well. A run that chose to say nothing (`silent`) has nothing to read
 * either. Any other outcome keeps the mark, because the topic is then the only place that has the
 * answer.
 *
 * Best-effort: the post is made by now, and failing here must not have it reported as failed.
 */
export const clearDeliveredRunUnread = async (
  db: LobeChatDatabase,
  operationId: string,
  result: OwnerChannelReportResult | WebhookChannelReportResult,
): Promise<void> => {
  if (result !== 'posted' && result !== 'silent') return;
  try {
    await TopicModel.clearRunUnread(db, operationId);
  } catch (error) {
    console.error('[channel:delivery] clearing the unread mark of %s failed:', operationId, error);
  }
};
