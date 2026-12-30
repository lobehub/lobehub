import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';

import { emitChange } from '@/server/services/realtime';

interface NoticeContext {
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}

/**
 * Tell the clients that may show this pending card that it was settled, so their cards stop
 * waiting without a poll. A reject that ends the run sends no run notice of its own. Workspace
 * members may be watching a shared conversation; outside a workspace only the user's own devices
 * show it.
 */
export const announceInterventionResolved = ({ serverDB, userId, workspaceId }: NoticeContext) =>
  emitChange(
    REALTIME_USER_TOPICS.interventions,
    workspaceId ? { db: serverDB, userIds: [userId], workspaceId } : { userIds: [userId] },
  );
