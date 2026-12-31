import { CUSTOM_DOCUMENT_FILE_TYPE, DERIVED_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';

import type { AttachmentCategory } from '@/database/repositories/fileAttachments';
import { lambdaClient, scopedLambdaClient } from '@/libs/trpc/client';
import {
  handleDocumentCountLimitError,
  revalidateAuthoredDocumentCount,
} from '@/services/document/countLimit';
import {
  type CheckFileHashResult,
  type FileItem,
  type FileListItem,
  type FileUploadRef,
  type KnowledgeItemStatus,
  type QueryFileListParams,
  type QueryFileListSchemaType,
  type ResourceCreatorFilter,
  type UploadFileParams,
} from '@/types/files';

/** Files one `countFileUsages` request covers; matches the server's cap. */
const FILE_USAGE_COUNT_CHUNK = 200;

interface CreateFileParams extends Omit<UploadFileParams, 'hash' | 'url'> {
  conversationAgentId?: string;
  /** Content hash of the uploaded bytes; `file.createFile` refuses an upload without one. */
  hash: string;
  knowledgeBaseId?: string;
  parentId?: string;
  ref?: FileUploadRef;
  url: string;
  visibility?: 'private' | 'public';
}

export class FileService {
  rehostImage = async (url: string) => lambdaClient.file.rehostImage.mutate({ url });

  createFile = async (
    params: Omit<UploadFileParams, 'hash' | 'url'> & {
      /** Agent whose conversation this upload is attached to; the server resolves its visibility. */
      conversationAgentId?: string;
      /** Content hash of the uploaded bytes; `file.createFile` refuses an upload without one. */
      hash: string;
      /**
       * What the upload belongs to; files filed into a library or folder are library
       * material. Omitted, the server takes it from `source`, else library material.
       */
      ref?: FileUploadRef;
      parentId?: string;
      url: string;
      /**
       * Workspace visibility for the new file. `undefined` lets the server
       * apply its default (top-level workspace uploads default to `'private'`,
       * children inherit their parent document). Personal mode ignores this.
       */
      visibility?: 'private' | 'public';
    },
    knowledgeBaseId?: string,
    /** Pins the scope the file is created in; `undefined` follows the active workspace. */
    workspaceId?: string | null,
  ): Promise<{ id: string; url: string }> => {
    return scopedLambdaClient(workspaceId).file.createFile.mutate({
      ...params,
      knowledgeBaseId,
    } satisfies CreateFileParams);
  };

  getFile = async (id: string): Promise<FileItem> => {
    const item = await lambdaClient.file.findById.query({ id });

    if (!item) {
      throw new Error('file not found');
    }

    return {
      createdAt: item.createdAt,
      id: item.id,
      name: item.name,
      size: item.size,
      source: item.source,
      type: item.fileType,
      updatedAt: item.updatedAt,
      url: item.url,
    };
  };

  /** Storage URL a canvas can read (no `/f/:id` redirect); see the router for why. */
  getReadableUrl = async (id: string): Promise<string> => {
    const { url } = await lambdaClient.file.getReadableUrl.query({ id });
    return url;
  };

  removeFile = async (id: string): Promise<void> => {
    await lambdaClient.file.removeFile.mutate({ id });
  };

  removeUnreferencedFile = async (id: string): Promise<void> => {
    await lambdaClient.file.removeUnreferencedFile.mutate({ id });
  };

  removeFiles = async (ids: string[]): Promise<void> => {
    await lambdaClient.file.removeFiles.mutate({ ids });
  };

  /** The places a file is used in that the caller can open, and how many others there are. */
  getFileUsages = async (id: string) => lambdaClient.file.getFileUsages.query({ id });

  /**
   * Places using each file, visible to the caller or not; unused files are absent.
   * Split into requests the server accepts, so any selection size works.
   */
  countFileUsages = async (ids: string[]): Promise<Record<string, number>> => {
    const unique = [...new Set(ids)];
    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += FILE_USAGE_COUNT_CHUNK) {
      chunks.push(unique.slice(i, i + FILE_USAGE_COUNT_CHUNK));
    }
    const results = await Promise.all(
      chunks.map((chunk) => lambdaClient.file.countFileUsages.query({ ids: chunk })),
    );
    return Object.assign({}, ...results);
  };

  /** One page of a 附件与生成 tab, newest first, each row with its most recent visible place. */
  listAttachments = async (params: {
    category: AttachmentCategory;
    cursor?: string;
    limit?: number;
  }) => lambdaClient.file.listAttachments.query(params);

  /** 存到云盘: makes the caller's own attachments library material; returns the ids that moved. */
  moveFilesToLibrary = async (ids: string[]) =>
    lambdaClient.file.moveFilesToLibrary.mutate({ ids });

  /** How many files each 附件与生成 tab holds and how much storage they take. */
  getAttachmentCounts = async () => lambdaClient.file.attachmentCounts.query();

  /** The caller's unlinked files: uploads whose owner is gone but that still count toward storage. */
  listOrphanedFiles = async () => lambdaClient.file.listOrphanedFiles.query();

  removeOrphanedFiles = async (ids: string[]) =>
    lambdaClient.file.removeOrphanedFiles.mutate({ ids });

  // V2.0 Migrate from getFiles to getKnowledgeItems
  getKnowledgeItems = async (params: QueryFileListParams) => {
    return lambdaClient.file.getKnowledgeItems.query(params as QueryFileListSchemaType);
  };

  getKnowledgeItemStatusesByIds = async (ids: string[]): Promise<KnowledgeItemStatus[]> => {
    return lambdaClient.file.getKnowledgeItemStatusesByIds.query({ ids });
  };

  resolveKnowledgeItemIds = async (params: QueryFileListParams) => {
    return lambdaClient.file.resolveKnowledgeItemIds.query(params as QueryFileListSchemaType);
  };

  deleteKnowledgeItemsByQuery = async (
    params: QueryFileListParams & { excludedIds?: string[] },
  ) => {
    return lambdaClient.file.deleteKnowledgeItemsByQuery.mutate(
      params as QueryFileListSchemaType & { excludedIds?: string[] },
    );
  };

  // V2.0 Migrate from getFileItem to getKnowledgeItem
  // This method handles both files (file_ prefix) and documents (docs_ prefix)
  getKnowledgeItem = async (id: string) => {
    // Detect type based on ID prefix
    if (id.startsWith('docs_')) {
      // Document (including folders) - use document endpoint
      const doc = await lambdaClient.document.getDocumentById.query({ id });
      if (!doc) return null;

      const backingFile = doc.fileId
        ? await lambdaClient.file.getFileItemById.query({ id: doc.fileId })
        : undefined;

      // Convert document to FileListItem format. A parsed file is addressed by its
      // `docs_` id while its chunks and tasks belong to the backing `file_` row, so
      // take them from there instead of reporting "no chunks" (#18051).
      return {
        chunkCount: backingFile?.chunkCount ?? null,
        chunkingError: backingFile?.chunkingError ?? null,
        chunkingStatus: backingFile?.chunkingStatus ?? null,
        content: doc.content,
        createdAt: doc.createdAt ? new Date(doc.createdAt) : new Date(),
        editorData: doc.editorData,
        embeddingError: backingFile?.embeddingError ?? null,
        embeddingStatus: backingFile?.embeddingStatus ?? null,
        fileId: doc.fileId,
        fileType: backingFile?.fileType || doc.fileType || CUSTOM_DOCUMENT_FILE_TYPE,
        finishEmbedding: backingFile?.finishEmbedding ?? false,
        id: doc.id,
        metadata: doc.metadata,
        name: backingFile?.name || doc.title || doc.filename || 'Untitled',
        parentId: doc.parentId,
        size: backingFile?.size || doc.totalCharCount || 0,
        slug: doc.slug,
        sourceType: DERIVED_DOCUMENT_SOURCE_TYPE,
        updatedAt: doc.updatedAt ? new Date(doc.updatedAt) : new Date(),
        url: backingFile?.url || doc.source || '',
      } as FileListItem;
    } else {
      // File - use dedicated file endpoint
      return lambdaClient.file.getFileItemById.query({ id });
    }
  };

  getFolderBreadcrumb = async (slug: string) => {
    return lambdaClient.document.getFolderBreadcrumb.query({ slug });
  };

  checkFileHash = async (
    hash: string,
    workspaceId?: string | null,
  ): Promise<CheckFileHashResult> => {
    return scopedLambdaClient(workspaceId).file.checkFileHash.mutate({ hash });
  };

  removeFileAsyncTask = async (id: string, type: 'embedding' | 'chunk') => {
    return lambdaClient.file.removeFileAsyncTask.mutate({ id, type });
  };

  updateFile = async (
    id: string,
    data: {
      metadata?: Record<string, any>;
      name?: string;
      parentId?: string | null;
    },
  ) => {
    return lambdaClient.file.updateFile.mutate({ id, ...data });
  };

  /** The Docs home list: pages and files mixed, newest update first. */
  getDocsHomeItems = async (
    tab: 'mine' | 'recent' | 'shared',
    limit?: number,
    filter?: ResourceCreatorFilter,
  ) => {
    return lambdaClient.file.homeItems.query({ ...filter, limit, tab });
  };

  /** Members and agents that made something: the options of the creator filters. */
  getResourceCreators = async (params: { filesOnly?: boolean; knowledgeBaseId?: string }) => {
    return lambdaClient.file.resourceCreators.query(params);
  };

  getRecentFiles = async (limit?: number, visibility?: QueryFileListParams['visibility']) => {
    return lambdaClient.file.recentFiles.query({ limit, visibility });
  };

  getRecentPages = async (limit?: number, visibility?: QueryFileListParams['visibility']) => {
    return lambdaClient.file.recentPages.query({ limit, visibility });
  };

  transferEntity = async (
    id: string,
    entityType: 'document' | 'file' | 'folder',
    targetWorkspaceId: string | null,
    targetVisibility?: 'private' | 'public',
  ) => {
    try {
      const result = await lambdaClient.file.transferEntity.mutate({
        entityType,
        id,
        targetVisibility,
        targetWorkspaceId,
      });
      if (entityType !== 'file') {
        void Promise.resolve(revalidateAuthoredDocumentCount()).catch((error) => {
          console.error('[FileService] Failed to revalidate authored document count:', error);
        });
      }
      return result;
    } catch (error) {
      handleDocumentCountLimitError(error);
      throw error;
    }
  };

  copyEntityToWorkspace = async (
    id: string,
    entityType: 'document' | 'file' | 'folder',
    targetWorkspaceId: string | null,
    targetVisibility?: 'private' | 'public',
  ) => {
    try {
      const result = await lambdaClient.file.copyEntityToWorkspace.mutate({
        entityType,
        id,
        targetVisibility,
        targetWorkspaceId,
      });
      if (entityType !== 'file' && targetWorkspaceId === null) {
        void Promise.resolve(revalidateAuthoredDocumentCount()).catch((error) => {
          console.error('[FileService] Failed to revalidate authored document count:', error);
        });
      }
      return result;
    } catch (error) {
      handleDocumentCountLimitError(error);
      throw error;
    }
  };

  publishFileToWorkspace = async (id: string): Promise<void> => {
    await lambdaClient.file.publishFileToWorkspace.mutate({ id });
  };

  setFileVisibility = async (id: string, visibility: 'private' | 'public'): Promise<void> => {
    await lambdaClient.file.setFileVisibility.mutate({ id, visibility });
  };
}

export const fileService = new FileService();
