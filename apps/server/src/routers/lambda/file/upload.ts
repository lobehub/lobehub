import { randomUUID } from 'node:crypto';

import { MAX_UPLOAD_FILE_SIZE, UPLOAD_FILE_SIZE_LIMIT_ERROR_MESSAGE } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import isEqual from 'fast-deep-equal';
import { z } from 'zod';

import {
  businessFileUploadCheck,
  businessGetFileStorageQuota,
} from '@/business/server/lambda-routers/file';
import { checkFileStorageUsage } from '@/business/server/trpc-middlewares/lambda';
import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import type { AgentModel } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';
import type { HeteroOperationCapability } from '@/libs/trpc/utils/internalJwt';
import type { FileService } from '@/server/services/file';
import { downloadRemoteImage } from '@/server/services/file/downloadRemoteImage';
import {
  FILE_REF_KINDS,
  FILE_REF_TYPES,
  type FileRef,
  FileSource,
  LIBRARY_FILE_REF,
  refTypeOfSource,
  stripAgentShareFileProvenance,
  toFileSource,
  UploadFileSchema,
} from '@/types/files';

import { assertKnowledgeBaseBrowsable } from '../_helpers/knowledgeBaseAccess';
import { fileProcedure, resolveAccessibleParentDocument } from './procedures';

const isStoredObjectAvailable = async (fileService: FileService, url: string): Promise<boolean> => {
  try {
    // Hash records can outlive their backing object, for example when generated
    // assets are cleaned up but the global hash row remains. Treat stale rows as
    // missing so the client uploads a fresh copy instead of reusing a dead key.
    await fileService.getFileMetadata(url);
    return true;
  } catch (error) {
    console.error('Failed to verify existing file hash storage object:', error);
    return false;
  }
};

/**
 * A run's operation token reaches `createFile` only to upload evidence into its
 * own acceptance round, or an image its tools returned (see
 * `authorizeHeteroOperationEvidence`). Keep what it creates out of the
 * creator's library: no folder or document parent, no knowledge base, no
 * visibility of its choice, and always filed under a source the resource
 * listings hide.
 *
 * An upload that names no source is evidence when the token may file evidence
 * (the acceptance CLI sends none), and a tool-result image otherwise (so does
 * the image uploader of a CLI released before `ToolResult` existed).
 *
 * One that names its conversation agent is a file the agent uploads on purpose
 * (`lh file upload`). In a public agent's run it is public: the members who read
 * the conversation, and the agent itself, cannot open a private file. The agent
 * is the one the run was recorded with, never the one the caller names.
 */
const scopeOperationTokenUpload = async <
  T extends {
    conversationAgentId?: string;
    knowledgeBaseId?: string;
    parentId?: string;
    source?: string;
    visibility?: 'private' | 'public';
  },
>(
  ctx: {
    agentModel: AgentModel;
    heteroOperationCapabilities?: HeteroOperationCapability[];
    serverDB: LobeChatDatabase;
    userId: string;
    workspaceId?: string | null;
  },
  operationId: string,
  input: T,
): Promise<T> => {
  const capabilities = ctx.heteroOperationCapabilities ?? [];
  const isAgentUpload =
    !!input.conversationAgentId &&
    input.source === undefined &&
    capabilities.includes('hetero:ingest');
  const allowed = [
    ...(capabilities.includes('acceptance:evidence') ? [FileSource.Acceptance] : []),
    ...(capabilities.includes('hetero:ingest') ? [FileSource.ToolResult] : []),
  ];
  const source = isAgentUpload
    ? FileSource.ToolResult
    : input.source === undefined
      ? allowed[0]
      : toFileSource(input.source);

  if (
    input.parentId ||
    input.knowledgeBaseId ||
    input.visibility === 'public' ||
    !source ||
    !allowed.includes(source)
  ) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: "This run's token can only upload acceptance evidence or tool-result images",
    });
  }

  if (!isAgentUpload || !ctx.workspaceId || input.visibility) {
    return { ...input, source, visibility: 'private' };
  }

  const operation = await new AgentOperationModel(
    ctx.serverDB,
    ctx.userId,
    ctx.workspaceId,
  ).findById(operationId);
  const agentVisibility =
    operation?.agentId && (await ctx.agentModel.getAgentVisibility(operation.agentId));
  return { ...input, source, visibility: agentVisibility === 'public' ? 'public' : 'private' };
};

export const uploadRouter = router({
  checkFileHash: fileProcedure
    .use(withScopedPermission('file:upload'))
    .use(checkFileStorageUsage)
    .input(z.object({ hash: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const existingFile = await ctx.fileModel.checkHash(input.hash);
      const existingHashUrl = existingFile?.isExist ? existingFile.url : undefined;
      if (!existingHashUrl) return existingFile;

      const isStorageAvailable = await isStoredObjectAvailable(ctx.fileService, existingHashUrl);

      return isStorageAvailable ? existingFile : { isExist: false };
    }),
  createFile: fileProcedure
    .use(withScopedPermission('file:upload'))
    .input(
      UploadFileSchema.omit({ url: true }).extend({
        /** Agent whose conversation this upload is attached to. */
        conversationAgentId: z.string().optional(),
        /**
         * Content hash of the uploaded bytes. Every file row references its
         * `global_files` row by this hash, so an upload without one is malformed.
         */
        hash: z.string().min(1),
        /**
         * What the upload belongs to. The owning object's id is never taken from
         * the client: the server binds it when it saves that object, which already
         * checks the caller may write it. Clients that predate refs send none,
         * and their uploads count as library material.
         */
        ref: z
          .strictObject({
            kind: z.enum(FILE_REF_KINDS).optional(),
            type: z.enum(FILE_REF_TYPES),
          })
          .optional(),
        parentId: z.string().optional(),
        url: z.string(),
        visibility: z.enum(['private', 'public']).optional(),
      }),
    )
    .mutation(async ({ ctx, input: requested }) => {
      const input = ctx.heteroOperationScope
        ? await scopeOperationTokenUpload(ctx, ctx.heteroOperationScope, requested)
        : requested;
      const metadata = stripAgentShareFileProvenance(input.metadata);
      const existingFile = await ctx.fileModel.checkHash(input.hash);
      const { isExist } = existingFile;
      const latestUpload = await ctx.fileUploadService.findLatest(input.url);
      if (!latestUpload && (await ctx.fileUploadService.hasAnyLiveSession(input.url))) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Upload pathname belongs to another session',
        });
      }
      // A storage key becomes a file of this caller only through its own upload
      // session, or through content dedup: the hash it names already maps to that
      // key in `global_files` (the `checkFileHash` hand-off). Any other key is
      // somebody else's object, or none at all.
      const isKnownContent = isExist && existingFile.url === input.url;
      if (!latestUpload && !isKnownContent) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'No upload session found for this file',
        });
      }

      const parentDocument = input.parentId
        ? await resolveAccessibleParentDocument(ctx, input.parentId)
        : undefined;
      const resolvedParentId = parentDocument?.id;
      const parentVisibility = parentDocument?.visibility;

      let knowledgeBaseVisibility: 'private' | 'public' | undefined;
      if (ctx.workspaceId && input.knowledgeBaseId) {
        const knowledgeBase = await ctx.knowledgeBaseModel.findById(input.knowledgeBaseId);
        if (!knowledgeBase) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Knowledge base not found' });
        }
        // Filing into a library is the same act as `addFilesToKnowledgeBase`,
        // so it needs the same access to the library's contents.
        await assertKnowledgeBaseBrowsable(ctx, input.knowledgeBaseId, {
          userId: knowledgeBase.userId,
          visibility: knowledgeBase.visibility ?? null,
          workspaceId: knowledgeBase.workspaceId ?? null,
        });
        knowledgeBaseVisibility = knowledgeBase.visibility;
      }

      // Every member can read a public agent's conversation, so an attachment
      // defaulted to the uploader's private space would tombstone for them. The
      // agent is resolved here, never trusted from the client's cached state.
      const isPublicAgentAttachment =
        !!ctx.workspaceId &&
        !!input.conversationAgentId &&
        !input.knowledgeBaseId &&
        !input.source &&
        !input.visibility &&
        !parentDocument &&
        (await ctx.agentModel.getAgentVisibility(input.conversationAgentId)) === 'public';
      const fileSource = isPublicAgentAttachment
        ? FileSource.ChatAttachment
        : toFileSource(input.source);

      // Visibility precedence (workspace mode only — personal mode ignores the
      // column entirely):
      //   1. A library upload always uses the knowledge base visibility.
      //   2. Otherwise an explicit caller value wins.
      //   3. Otherwise inherit the parent document's visibility so a file
      //      uploaded inside a private folder stays private.
      //   4. Agent-document uploads default to 'public' to match their document's
      //      access contract; their source keeps them out of resource listings.
      //   5. Attachments in a public agent's conversation default to 'public';
      //      their source keeps them out of resource listings. Flipping one back
      //      to private or deleting it still tombstones the card.
      //   6. Otherwise default top-level uploads to 'private' so new content
      //      starts in the creator's private space (mirrors the Pages spec).
      const resolvedVisibility: 'private' | 'public' | undefined = ctx.workspaceId
        ? (knowledgeBaseVisibility ??
          input.visibility ??
          parentVisibility ??
          (input.source === FileSource.AgentDocument || isPublicAgentAttachment
            ? 'public'
            : 'private'))
        : undefined;

      // Filing into a knowledge base or a folder makes the upload library material.
      // An upload that names no ref (Lobot, an older client, an operation token) is
      // owned by what its source says it was made for, else it is library material,
      // marked as a guess so the message that sends it can still claim it.
      const sourceRefType = refTypeOfSource(fileSource);
      const ref: FileRef =
        input.knowledgeBaseId || resolvedParentId
          ? LIBRARY_FILE_REF
          : (input.ref ??
            (sourceRefType ? { type: sourceRefType } : { ...LIBRARY_FILE_REF, defaulted: true }));

      if (latestUpload?.status === 'settled') {
        const settledFile = latestUpload.fileId
          ? await ctx.fileModel.findById(latestUpload.fileId)
          : undefined;
        const isRetry =
          !!settledFile &&
          !input.knowledgeBaseId &&
          isExist &&
          existingFile.url === input.url &&
          settledFile.fileHash === input.hash &&
          settledFile.fileType === input.fileType &&
          settledFile.name === input.name &&
          settledFile.parentId === (resolvedParentId ?? null) &&
          settledFile.size === input.size &&
          (settledFile.source ?? undefined) === fileSource &&
          settledFile.url === input.url &&
          (!ctx.workspaceId || settledFile.visibility === resolvedVisibility) &&
          // The same bytes uploaded for another ref are a new file, not a retry.
          (settledFile.refType ?? LIBRARY_FILE_REF.type) === ref.type &&
          isEqual(
            settledFile.metadata,
            ref.kind || ref.defaulted
              ? {
                  ...metadata,
                  ...(ref.kind && { refKind: ref.kind }),
                  ...(ref.defaulted && { refDefaulted: true }),
                }
              : (metadata ?? null),
          );

        if (isRetry) {
          return {
            id: settledFile.id,
            url: await ctx.fileService.getFileAccessUrl(settledFile),
          };
        }

        // The same global object can be referenced by multiple logical files.
        // A non-identical request is the normal dedup path, not a stale retry.
        // Filing the settled object again must keep the hash it was settled under:
        // removing a file releases its object once no other file shares its hash, so a
        // row under any other hash could drop an object files deduplicated onto still use.
        const keepsSettledHash = settledFile?.fileHash === input.hash;
        if (!keepsSettledHash && !isKnownContent) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'This upload was recorded with different content',
          });
        }
      } else if (latestUpload && latestUpload.status !== 'active') {
        throw new TRPCError({ code: 'CONFLICT', message: 'Upload session is no longer active' });
      }

      const activeUpload =
        latestUpload?.status === 'active'
          ? await ctx.fileUploadService.touchActive(input.url)
          : undefined;
      if (latestUpload?.status === 'active' && !activeUpload) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Upload session is no longer active' });
      }

      let actualSize: number;
      if (activeUpload) {
        try {
          const { contentLength } = await ctx.fileService.getFileMetadata(input.url);
          actualSize = contentLength;
        } catch {
          await ctx.fileUploadService.releaseBestEffort(input.url);
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Uploaded file is unavailable' });
        }

        if (input.size !== activeUpload.size || actualSize !== activeUpload.size) {
          await ctx.fileUploadService.releaseBestEffort(input.url);
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Uploaded file size mismatch' });
        }
      } else {
        actualSize = input.size;
        try {
          const { contentLength } = await ctx.fileService.getFileMetadata(input.url);
          if (contentLength >= 1) actualSize = contentLength;
        } catch {
          // A deduplicated or already settled object keeps the size the caller sent.
        }
      }

      if (actualSize < 0) {
        await businessFileUploadCheck({
          actualSize,
          clientIp: ctx.clientIp ?? undefined,
          inputSize: input.size,
          url: input.url,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'File size cannot be negative' });
      }

      if (actualSize > MAX_UPLOAD_FILE_SIZE) {
        throw new TRPCError({
          code: 'PAYLOAD_TOO_LARGE',
          message: UPLOAD_FILE_SIZE_LIMIT_ERROR_MESSAGE,
        });
      }

      // Storage I/O must finish before the transaction borrows a pooled connection.
      const missingHashUrl =
        isExist &&
        existingFile.url &&
        existingFile.url !== input.url &&
        !(await isStoredObjectAvailable(ctx.fileService, existingFile.url))
          ? existingFile.url
          : undefined;

      const { id } = await ctx.serverDB.transaction(async (trx) => {
        // Apply a missing-object probe only to the pointer it observed, and decide whether to
        // insert the global row from the current mapping rather than the pre-transaction read.
        const currentFile = await ctx.fileModel.checkHash(input.hash, trx);
        if (missingHashUrl && currentFile.isExist && currentFile.url === missingHashUrl) {
          await ctx.fileModel.updateGlobalFile(
            input.hash,
            {
              metadata,
              url: input.url,
            },
            trx,
          );
        }

        const createFile = () =>
          ctx.fileModel.create(
            {
              fileHash: input.hash,
              fileType: input.fileType,
              knowledgeBaseId: input.knowledgeBaseId,
              metadata,
              name: input.name,
              ref,
              parentId: resolvedParentId,
              size: actualSize,
              // Attribution the caller supplied (e.g. a page-editor paste). The
              // wire type is a loose string for older clients, so unknown values
              // are dropped rather than persisted — `source` drives the resource
              // library's origin filter and its hidden-source exclusion.
              source: fileSource,
              url: input.url,
              ...(resolvedVisibility ? { visibility: resolvedVisibility } : {}),
            },
            // if the file is not exist in global file, create a new one
            !currentFile.isExist,
            trx,
          );

        if (activeUpload) {
          const lockedUpload = await ctx.fileUploadService.model.findLatestByPathnameForUpdate(
            input.url,
            trx,
          );
          if (lockedUpload?.id !== activeUpload.id || lockedUpload.status !== 'active') {
            throw new TRPCError({
              code: 'CONFLICT',
              message: 'Upload session is no longer active',
            });
          }

          const file = await createFile();
          const settled = await ctx.fileUploadService.model.settle(lockedUpload.id, file.id, trx);
          if (!settled) {
            throw new TRPCError({ code: 'CONFLICT', message: 'Upload could not be settled' });
          }
          return file;
        }

        await businessFileUploadCheck({
          actualSize,
          clientIp: ctx.clientIp ?? undefined,
          inputSize: input.size,
          transaction: trx,
          url: input.url,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });

        return createFile();
      });

      return { id, url: await ctx.fileService.getFileAccessUrl({ id, url: input.url }) };
    }),
  // Read-only and deliberately not behind `checkFileStorageUsage`: it explains
  // the rejection that middleware produces.
  getStorageQuota: fileProcedure
    .use(withScopedPermission('file:upload'))
    .query(({ ctx }) =>
      businessGetFileStorageQuota({ userId: ctx.userId, workspaceId: ctx.workspaceId }),
    ),
  rehostImage: fileProcedure
    .use(withScopedPermission('file:upload'))
    .use(checkFileStorageUsage)
    .input(z.object({ url: z.url() }))
    .mutation(async ({ ctx, input }) => {
      // SSRF-safe: `downloadRemoteImage` accepts only credential-free http(s) URLs and
      // fetches through `ssrfSafeFetch`, which validates resolved addresses at connect
      // time and on every redirect hop.
      const { buffer, extension, mimeType } = await downloadRemoteImage(input.url);
      const pathname = `images/${ctx.userId}/${randomUUID()}.${extension}`;
      const result = await ctx.fileService.uploadFromBuffer(
        buffer,
        mimeType,
        pathname,
        (transaction) =>
          businessFileUploadCheck({
            actualSize: buffer.length,
            clientIp: ctx.clientIp ?? undefined,
            inputSize: buffer.length,
            transaction,
            url: pathname,
            userId: ctx.userId,
            workspaceId: ctx.workspaceId,
          }),
        { ref: { type: 'document' }, source: FileSource.PageEditor, visibility: 'private' },
      );
      return { fileId: result.fileId, url: result.url };
    }),
});
