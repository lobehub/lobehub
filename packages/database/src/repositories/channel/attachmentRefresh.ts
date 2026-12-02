import { and, eq, inArray } from 'drizzle-orm';

import { channelMessageFiles, channelMessages } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { normalizeWorkspaceId } from '../../utils/workspace';
import { channelAttachments } from './attachments';
import { ChannelError } from './error';
import { findOpenChannel } from './projectAccess';
import { isShareVisitorChannelReadable } from './shareVisitors';
import type { ChannelAccess } from './types';

/**
 * The attachments among `fileIds` that messages of `channelId` still carry, for a client to sign
 * fresh URLs when the ones it stored have expired. The caller reads the Channel the way `detail`
 * admits it: as a member (`access`, from `ChannelRepository.findAccess`), as a reader of an open
 * project Channel, or as the share's owner reading a visitor's conversation. A file id the Channel
 * never carried, or no longer carries, is left out rather than signed.
 */
export const readableChannelAttachments = (
  db: LobeChatDatabase,
  params: {
    access: ChannelAccess | undefined;
    channelId: string;
    fileIds: string[];
    userId: string;
    workspaceId?: string | null;
  },
) =>
  db.transaction(async (tx) => {
    const { access, channelId, fileIds, userId } = params;
    const workspaceId = normalizeWorkspaceId(params.workspaceId);
    const readable = access
      ? !access.channel.isDeleted
      : !!(await findOpenChannel(tx, userId, workspaceId, channelId)) ||
        (await isShareVisitorChannelReadable(tx, userId, channelId));
    if (!readable) throw new ChannelError('NOT_FOUND', 'Channel not found');
    if (!fileIds.length) return [];

    const carried = await tx
      .selectDistinct({ fileId: channelMessageFiles.fileId })
      .from(channelMessageFiles)
      .innerJoin(channelMessages, eq(channelMessages.id, channelMessageFiles.messageId))
      .where(
        and(eq(channelMessages.channelId, channelId), inArray(channelMessageFiles.fileId, fileIds)),
      );
    return channelAttachments(
      tx,
      carried.map((row) => row.fileId),
    );
  });
