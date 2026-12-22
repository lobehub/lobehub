import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { isModelImageFileType } from '@/database/models/message/attachments';
import { messages, messagesFiles } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import { resolveInlineImages } from '@/server/services/file/inlineImages';
import { resolveAttachmentMetadata } from '@/server/services/file/resolveAttachments';

import { verifyFiles } from '../attachments';
import { type LockedTurn, revoked } from '../state';

const binding = z.object({
  fileIds: z.array(z.string().min(1)).optional(),
  prompt: z.string(),
});

/** Only a currently authorized, matching device claim receives download
 * links. The durable plan holds the original file IDs and user text. */
export async function claimAttachments({ db, row }: LockedTurn, argumentsJson: string) {
  const { fileIds = [], prompt } = binding.parse(JSON.parse(argumentsJson));
  const scope = { db, userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const ids = [...new Set(fileIds)];
  if (ids.length) {
    const messageId = row.appContext?.sourceMessageId;
    if (!messageId || !row.topicId) revoked();
    const attached = await db
      .select({ id: messagesFiles.fileId })
      .from(messagesFiles)
      .innerJoin(messages, eq(messages.id, messagesFiles.messageId))
      .where(
        and(
          eq(messages.id, messageId),
          eq(messages.userId, row.userId),
          eq(messages.topicId, row.topicId),
          notTrashed(messages.isDeleted),
          inArray(messagesFiles.fileId, ids),
        ),
      );
    if (attached.length !== ids.length) revoked();
    await verifyFiles(db, scope, ids);
  }
  const files = ids.length ? await resolveAttachmentMetadata({ ...scope, fileIds: ids }) : [];
  if (files.length !== ids.length || files.some((file) => !file.url)) revoked();
  const images = files
    .filter((file) => isModelImageFileType(file.fileType))
    .map(({ id, url }) => ({ id, url }));
  images.push(...(await resolveInlineImages(scope, prompt, ids)));
  if (!images.length && !files.length) return;
  return {
    files: files
      .filter((file) => !isModelImageFileType(file.fileType))
      .map(({ id, name, url, size, fileType }) => ({ fileType, id, name, size, url })),
    images,
  };
}
