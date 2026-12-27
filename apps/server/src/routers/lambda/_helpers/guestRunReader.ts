import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { MessageService } from '@/server/services/message';

interface GuestRunReaderCtx {
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}

const SHARE_VISITOR = { includeShareVisitor: true } as const;

/**
 * Reads of a guest's Channel run: an Agent answering someone outside its own users, stored under
 * the Agent owner's account with the guest as `senderId`. Every ordinary read leaves such topics
 * out, so the reads behind the topic page fall back to these once they come back empty: ordinary
 * topics pay nothing for it. Writes stay refused (`shareVisitorTargetGuard.ts`), because the
 * conversation is the guest's.
 *
 * Both return undefined unless the caller may read the run (`readableChannelTopic`), which leaves
 * the caller with the empty answer it already had.
 */
export const guestRunMessageModel = async (
  { serverDB, userId, workspaceId }: GuestRunReaderCtx,
  topicId: string,
): Promise<MessageModel | undefined> => {
  const wsId = workspaceId ?? undefined;
  const topic = await new TopicModel(serverDB, userId, wsId).findReadableGuestRun(topicId);
  return topic && new MessageModel(serverDB, userId, wsId, undefined, SHARE_VISITOR);
};

/** The by-id twin of {@link guestRunMessageModel}: the readable messages among `messageIds`. */
export const guestRunMessages = async (
  { serverDB, userId, workspaceId }: GuestRunReaderCtx,
  messageIds: string[],
): Promise<
  { messageIds: string[]; messageModel: MessageModel; messageService: MessageService } | undefined
> => {
  const wsId = workspaceId ?? undefined;
  const messageModel = new MessageModel(serverDB, userId, wsId, undefined, SHARE_VISITOR);
  const readable = await messageModel.findReadableGuestRunMessageIds(messageIds);
  if (readable.length === 0) return;
  return {
    messageIds: readable,
    messageModel,
    messageService: new MessageService(serverDB, userId, wsId, SHARE_VISITOR),
  };
};
