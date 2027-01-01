import { type LobeChatDatabase } from '@lobechat/database';
import type { FileItem } from '@lobechat/database/schemas';
import { isTranscriptVideo } from '@lobechat/utils/isChunkingUnsupported';

import { FILE_PARSE_SIZE_LIMIT_ERROR_MESSAGE, MAX_FILE_PARSE_SIZE } from '@/const/file';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { FileModel } from '@/database/models/file';
import { getChunkingLoaderType } from '@/libs/document-loaders/loaderType';
import { type ChunkContentParams } from '@/server/modules/ContentChunk';
import { ContentChunk } from '@/server/modules/ContentChunk';
import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  AsyncTaskType,
} from '@/types/asyncTask';

export class ChunkService {
  private userId: string;
  private workspaceId?: string;
  private chunkClient: ContentChunk;
  private fileModel: FileModel;
  private asyncTaskModel: AsyncTaskModel;

  constructor(serverDB: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.workspaceId = workspaceId;

    this.chunkClient = new ContentChunk();

    this.fileModel = new FileModel(serverDB, userId, workspaceId);
    this.asyncTaskModel = new AsyncTaskModel(serverDB, userId, workspaceId);
  }

  async chunkContent(params: ChunkContentParams) {
    return this.chunkClient.chunkContent(params);
  }

  async asyncEmbeddingFileChunks(fileId: string) {
    const result = await this.fileModel.findById(fileId);

    if (!result) return;

    // 1. create a asyncTaskId
    const asyncTaskId = await this.asyncTaskModel.create({
      status: AsyncTaskStatus.Pending,
      type: AsyncTaskType.Embedding,
    });

    await this.fileModel.update(fileId, { embeddingTaskId: asyncTaskId });

    // Async router will read keyVaults from DB, no need to pass jwtPayload.
    // Kept dynamic on purpose: the async router imports this chunk service, so a
    // static import here would form a real module cycle that `lint:circular`
    // (madge) rejects. Call-time import breaks the static edge.
    const { createAsyncCaller } = await import('@/server/routers/async');
    const asyncCaller = await createAsyncCaller({ userId: this.userId });

    // trigger embedding task asynchronously
    try {
      await asyncCaller.file.embeddingChunks({
        fileId,
        taskId: asyncTaskId,
        workspaceId: this.workspaceId,
      });
    } catch (e) {
      console.error('[embeddingFileChunks] error:', e);

      // The async procedure ran and rejected the task itself (for example, a business
      // middleware recorded that the vector quota is full). Keep that error: the generic
      // APP_URL hint below is only right when the request never reached the server.
      const task = await this.asyncTaskModel.findById(asyncTaskId);
      if (task?.status === AsyncTaskStatus.Error) return asyncTaskId;

      await this.asyncTaskModel.update(asyncTaskId, {
        error: new AsyncTaskError(
          AsyncTaskErrorType.TaskTriggerError,
          'trigger chunk embedding async task error. Please make sure the APP_URL is available from your server. You can check the proxy config or WAF blocking',
        ),
        status: AsyncTaskStatus.Error,
      });
    }

    return asyncTaskId;
  }

  // Legacy document-only callers do not authorize sending media to an ASR provider.
  async asyncParseFileToChunks(fileId: string, skipExist?: boolean) {
    const file = await this.fileModel.findById(fileId);
    if (file) return this.enqueueFileParse(file, { skipExist });
  }

  async enqueueFileParse(
    file: Pick<FileItem, 'chunkTaskId' | 'fileType' | 'id' | 'name' | 'size'>,
    options: { skipExist?: boolean; transcribeVideo?: boolean },
  ) {
    if (options.skipExist && file.chunkTaskId) return;
    if (
      isTranscriptVideo(file.fileType)
        ? !options.transcribeVideo
        : !getChunkingLoaderType(file.name)
    )
      return;

    const fileId = file.id;
    const tooLarge = file.size > MAX_FILE_PARSE_SIZE;
    const asyncTaskId = await this.asyncTaskModel.create({
      status: tooLarge ? AsyncTaskStatus.Error : AsyncTaskStatus.Processing,
      type: AsyncTaskType.Chunking,
    });

    await this.fileModel.update(fileId, { chunkTaskId: asyncTaskId });

    if (tooLarge) {
      await this.asyncTaskModel.update(asyncTaskId, {
        error: new AsyncTaskError(
          AsyncTaskErrorType.FileTooLargeToParse,
          FILE_PARSE_SIZE_LIMIT_ERROR_MESSAGE,
        ),
        status: AsyncTaskStatus.Error,
      });

      return asyncTaskId;
    }

    // Async router will read keyVaults from DB, no need to pass jwtPayload.
    // Kept dynamic on purpose: the async router imports this chunk service, so a
    // static import here would form a real module cycle that `lint:circular`
    // (madge) rejects. Call-time import breaks the static edge.
    const { createAsyncCaller } = await import('@/server/routers/async');
    const asyncCaller = await createAsyncCaller({ userId: this.userId });

    // trigger parse file task asynchronously
    asyncCaller.file
      .parseFileToChunks({ fileId, taskId: asyncTaskId, workspaceId: this.workspaceId })
      .catch(async (e) => {
        console.error('[ParseFileToChunks] error:', e);

        await this.asyncTaskModel.update(asyncTaskId, {
          error: new AsyncTaskError(
            AsyncTaskErrorType.TaskTriggerError,
            'trigger chunk embedding async task error. Please make sure the APP_URL is available from your server. You can check the proxy config or WAF blocking',
          ),
          status: AsyncTaskStatus.Error,
        });
      });

    return asyncTaskId;
  }
}
