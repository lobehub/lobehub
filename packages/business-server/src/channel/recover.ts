import type { LobeChatDatabase } from '@lobechat/database';

import { recoverChannels as recover } from '@/server/services/channel/recover';

/** Bounded recovery of collaboration channel work, invoked by the runtime recovery sweep. */
export const recoverChannels = (db: LobeChatDatabase): Promise<void> => recover(db);
