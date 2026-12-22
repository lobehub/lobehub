import type { FileItem } from '@lobechat/database/schemas';
import { FileSource, MAX_SLIDES_FILE_BYTES } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import { FileShareModel } from '@/database/models/fileShare';
import type { SlidesFileRef } from '@/database/models/work/slides';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { FileService } from '@/server/services/file';

export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export const MAX_DECK_BYTES = MAX_SLIDES_FILE_BYTES;

export const isPptx = (file: { fileType?: string | null; name?: string | null }) =>
  file.fileType === PPTX_MIME || /\.pptx$/i.test(file.name ?? '');

export const createDeckFileStore = (db: LobeChatDatabase, userId: string, workspaceId?: string) => {
  const files = new FileService(db, userId, workspaceId);
  const shares = new FileShareModel(db, userId, workspaceId);

  return {
    describe: async (file: FileItem): Promise<SlidesFileRef> => ({
      fileId: file.id,
      mimeType: PPTX_MIME,
      name: file.name,
      size: file.size,
      url: await files.getFileAccessUrl(file),
    }),

    read: (file: Pick<FileItem, 'url'>) => files.getFileByteArray(file.url),

    write: async (
      bytes: Uint8Array,
      name: string,
      visibility: 'private' | 'public' = 'private',
    ): Promise<SlidesFileRef> => {
      const buffer = Buffer.from(bytes);
      const pathname = `files/${userId}/${nanoid()}/${name}`;
      const quotaCheck = (transaction?: Transaction) =>
        businessFileUploadCheck({
          actualSize: buffer.length,
          inputSize: buffer.length,
          transaction,
          url: pathname,
          userId,
          workspaceId,
        });
      await quotaCheck();
      const { fileId, url } = await files.uploadFromBuffer(
        buffer,
        PPTX_MIME,
        pathname,
        quotaCheck,
        {
          source: FileSource.Slides,
          visibility,
        },
      );
      return { fileId, mimeType: PPTX_MIME, name, size: buffer.length, url };
    },

    /** Drop a file an editing session replaced, unless something else or a link uses it. */
    discard: async (fileId: string) => {
      try {
        if (await shares.getByFileId(fileId)) return;
        await files.removeUnreferencedFile(fileId, FileSource.Slides);
      } catch (error) {
        console.error('[slides] failed to remove a replaced file:', error);
      }
    },
  };
};

export type DeckFileStore = ReturnType<typeof createDeckFileStore>;
