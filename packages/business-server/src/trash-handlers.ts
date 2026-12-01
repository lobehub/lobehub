import type { TrashResourceType } from '@lobechat/types';

import { channelHandler } from '@/server/services/trash/handlers/channel';
import { channelThreadHandler } from '@/server/services/trash/handlers/channelThread';
import type { TrashHandler } from '@/server/services/trash/handlers/types';

/** Recycle-bin handlers for resource kinds registered alongside the built-in ones. */
export const businessTrashHandlers: Partial<Record<TrashResourceType, TrashHandler>> = {
  channel: channelHandler,
  channelThread: channelThreadHandler,
};
