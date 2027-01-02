import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';

import { AgentRunBoardModel } from '@/database/models/agentRunBoard';
import { canNotifyUsers, notifyUsers } from '@/server/services/user/notify';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { resolveRecipients } from './recipients';

export interface RunChangeContext {
  db: LobeChatDatabase;
  operationId: string;
  userId: string;
  workspaceId?: string | null;
}

/**
 * Tell the clients that can see a run that it started, parked or settled. A workspace notice
 * only reaches the other members when the run is on the team board; any other run tells its
 * owner alone.
 */
export const announceRunChange = ({ db, operationId, userId, workspaceId }: RunChangeContext) => {
  if (!canNotifyUsers()) return;
  afterUnscoped(async () => {
    try {
      const shared = workspaceId
        ? await new AgentRunBoardModel(db, workspaceId).isOperationVisible(operationId)
        : false;
      const recipients =
        workspaceId && shared
          ? await resolveRecipients({ db, userIds: [userId], workspaceId })
          : [userId];
      if (recipients.length > 0) await notifyUsers(REALTIME_USER_TOPICS.runs, recipients);
    } catch (error) {
      console.error('[RunNotices] failed to announce a run change:', error);
    }
  });
};
