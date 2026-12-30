import type { RealtimeUserTopic } from '@lobechat/const';

import { canNotifyUsers, notifyUsers } from '@/server/services/user/notify';
import { after } from '@/server/utils/scheduleAfterResponse';

import { type Recipients, resolveRecipients } from './recipients';

/**
 * Tell the recipients' open clients that something of `topic` changed, so views listening on it
 * re-read. Call it after the write succeeded, outside its transaction. It returns at once: the
 * notice goes out after the response (immediately where there is no request, e.g. a workflow),
 * and a failed lookup or gateway call is reported there, never thrown at the caller.
 *
 * Delivery is best-effort. Clients re-read on reconnect and keep a fallback poll, so a lost
 * notice only delays a refresh.
 */
export const emitChange = (topic: RealtimeUserTopic, to: Recipients): void => {
  // Self-hosted without a gateway: nobody can hear it, so skip the recipient lookups too.
  if (!canNotifyUsers()) return;
  after(async () => {
    const userIds = await resolveRecipients(to);
    if (userIds.length > 0) await notifyUsers(topic, userIds);
  });
};
