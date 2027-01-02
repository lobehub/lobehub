import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { businessFileTransferStorageCheck } from '@/business/server/lambda-routers/file';
import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { FREE_DOCUMENT_HISTORY_WINDOW_DAYS } from '@/const/documentHistory';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { ChunkModel } from '@/database/models/chunk';
import { DOCUMENT_TRANSFER_FOREIGN_ROWS, DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { ResourcePermissionModel } from '@/database/models/resourcePermission';
import { WorkModel } from '@/database/models/work';
import { DEFAULT_RESOURCE_ACCESS_LEVELS } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { assertAgentUsableBy } from '@/database/utils/agent-access';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { DocumentService } from '@/server/services/document';
import { copyStoredBody } from '@/server/services/document/bodyStorage';
import { resolveDocumentWrite } from '@/server/services/document/editorData';
import {
  assertCanCreateInKnowledgeBase,
  assertCanCreateUnderParent,
  createDocumentFromInput,
  updateDocumentFromInput,
} from '@/server/services/document/writeFlow';
import { assertPersonalDocumentTransferWithinCountLimit } from '@/server/services/document/writeLimit';
import { getDocumentForViewer } from '@/server/services/documentAccess';
import { FileService } from '@/server/services/file';
import { resolvePageAccess } from '@/server/services/pageCollab';
import { snapshotPageThroughRoom } from '@/server/services/pageCollab/bodyWriter';
import { dropPageRooms } from '@/server/services/pageCollab/notify';
import { leaveBlockedPageRoom } from '@/server/services/pageCollab/singleWriter';
import { withStoredPageSize } from '@/server/services/pageCollab/size';
import {
  assertCanPerformResourceAction,
  buildResourcePermissionState,
} from '@/server/services/resourcePermission';
import { hasWorkspaceScopedPermission } from '@/server/services/workspacePermission';
import { TransferErrorCode } from '@/types/transferError';

import { isWorkspaceNonOwner } from './_helpers/assertWorkspaceRowManageable';
import {
  assertContentsNotInRestrictedKnowledgeBase,
  getRestrictedKnowledgeBaseIds,
} from './_helpers/knowledgeBaseAccess';
import { resolveRootOperation } from './_helpers/runProvenance';
import {
  compareDocumentHistoryItemsInputSchema,
  DOCUMENT_CONTENT_MAX_LENGTH,
  DOCUMENT_EDITOR_DATA_MAX_LENGTH,
  getDocumentHistoryItemInputSchema,
  listDocumentHistoryInputSchema,
  saveDocumentHistoryInputSchema,
  updateDocumentInputSchema,
} from './_schema/documentHistory';

const getFreeDocumentHistorySince = () => {
  const now = Date.now();

  return new Date(now - FREE_DOCUMENT_HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
};

/**
 * The run a write names, when it may be credited with it: only an owned
 * operation that is still running. A stale `LOBEHUB_OPERATION_ID` left in a
 * shell must not credit a finished run, and a failed lookup never fails the write.
 */
const findCreditedOperation = async (
  { operationModel }: { operationModel: AgentOperationModel },
  operationId?: string,
) => {
  if (!operationId) return;
  try {
    const operation = await operationModel.findOwnOperationById(operationId);
    return operation?.status === 'running' ? operation : undefined;
  } catch (error) {
    console.error('[document] Failed to look up the run writing the document', error);
  }
};

type CreditedOperation = Awaited<ReturnType<typeof findCreditedOperation>>;

/**
 * Credit a document written inside an agent run to that run as a Work version,
 * so run consumers (a Goal harvesting a Task's deliverables) can find it. Agents
 * that write through the `lh doc` CLI never pass through a tool runtime, which is
 * where document Work is otherwise registered.
 *
 * Attribution is best effort and never fails the write: any provenance or
 * bookkeeping failure just leaves the document unattributed.
 */
const registerRunDocumentWork = async (
  ctx: { operationModel: AgentOperationModel; workModel: WorkModel },
  params: {
    changeType: 'created' | 'updated';
    documentId: string;
    operation: CreditedOperation;
    toolName: string;
  },
) => {
  const { operation } = params;
  if (!operation) return;
  try {
    const rootOperation = await resolveRootOperation(
      (id) => ctx.operationModel.findOwnOperationById(id),
      operation,
    );
    await ctx.workModel.registerDocument({
      agentId: operation.agentId,
      changeType: params.changeType,
      documentId: params.documentId,
      rootOperationId: rootOperation.id,
      toolIdentifier: 'lobehub-document',
      toolName: params.toolName,
      topicId: operation.topicId,
    });
  } catch (error) {
    console.error('[document] Failed to credit the document to its run', error);
  }
};

/**
 * The agent to record as a document's creator: the one behind the credited run,
 * else the agent a client-side tool call names, when the caller may use it. Like
 * the Work, this is best effort and never fails the write.
 */
const resolveCreatorAgentId = async (
  ctx: { serverDB: LobeChatDatabase; userId: string; workspaceId?: string | null },
  operation: CreditedOperation,
  agentId?: string,
): Promise<string | undefined> => {
  if (operation?.agentId) return operation.agentId;
  if (!agentId) return;
  try {
    await assertAgentUsableBy(ctx.serverDB, agentId, {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId ?? undefined,
    });
    return agentId;
  } catch (error) {
    console.error('[document] Failed to resolve the agent creating the document', error);
  }
};

const documentProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      chunkModel: new ChunkModel(ctx.serverDB, ctx.userId, wsId),
      documentModel: new DocumentModel(ctx.serverDB, ctx.userId, wsId),
      documentService: new DocumentService(ctx.serverDB, ctx.userId, wsId),
      fileModel: new FileModel(ctx.serverDB, ctx.userId, wsId),
      messageModel: new MessageModel(ctx.serverDB, ctx.userId, wsId),
      operationModel: new AgentOperationModel(ctx.serverDB, ctx.userId, wsId),
      workModel: new WorkModel(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

export const documentRouter = router({
  countAuthoredDocuments: documentProcedure
    .use(withScopedPermission('document:read'))
    .query(async ({ ctx }) => {
      if (ctx.workspaceId) return 0;
      return ctx.documentModel.countPersonalAuthoredDocuments();
    }),

  createDocument: documentProcedure
    .use(withScopedPermission('document:create'))
    .input(
      z.object({
        /** The agent whose client-side tool call writes this document. */
        agentId: z.string().optional(),
        content: z.string().max(DOCUMENT_CONTENT_MAX_LENGTH).optional(),
        editorData: z.string().max(DOCUMENT_EDITOR_DATA_MAX_LENGTH).optional(),
        fileType: z.string().optional(),
        knowledgeBaseId: z.string().optional(),
        metadata: z.record(z.string(), z.any()).optional(),
        /** The agent run writing this document; credits it to that run as Work. */
        operationId: z.string().optional(),
        parentId: z.string().optional(),
        slug: z.string().optional(),
        title: z.string(),
        // Workspace-only knob; ignored in personal mode by the model layer.
        // When omitted, user-authored workspace docs default to private.
        visibility: z.enum(['private', 'public']).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { agentId, operationId, ...documentInput } = input;
      const operation = await findCreditedOperation(ctx, operationId);
      const document = await createDocumentFromInput(ctx, {
        ...documentInput,
        createdByAgentId: await resolveCreatorAgentId(ctx, operation, agentId),
      });
      await registerRunDocumentWork(ctx, {
        changeType: 'created',
        documentId: document.id,
        operation,
        toolName: 'createDocument',
      });
      return document;
    }),

  createDocuments: documentProcedure
    .use(withScopedPermission('document:create'))
    .input(
      z.object({
        documents: z.array(
          z.object({
            content: z.string().max(DOCUMENT_CONTENT_MAX_LENGTH).optional(),
            editorData: z.string().max(DOCUMENT_EDITOR_DATA_MAX_LENGTH).optional(),
            fileType: z.string().optional(),
            knowledgeBaseId: z.string().optional(),
            metadata: z.record(z.string(), z.any()).optional(),
            parentId: z.string().optional(),
            slug: z.string().optional(),
            title: z.string(),
            visibility: z.enum(['private', 'public']).optional(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Process each document: resolve parentId and parse editorData
      const processedDocuments = await Promise.all(
        input.documents.map(async (doc) => {
          // Resolve parentId if it's a slug
          let resolvedParentId = doc.parentId;
          if (doc.parentId) {
            const docBySlug = await ctx.documentModel.findBySlug(doc.parentId);
            if (docBySlug) {
              resolvedParentId = docBySlug.id;
            }
          }

          const { content, editorData } = await resolveDocumentWrite({
            content: doc.content,
            editorData: doc.editorData ? JSON.parse(doc.editorData) : undefined,
            fileType: doc.fileType,
            title: doc.title,
          });

          return {
            ...doc,
            content,
            editorData,
            parentId: resolvedParentId,
          };
        }),
      );

      // Same parent-edit guard as `createDocument`, deduped across the batch.
      const parentIds = [
        ...new Set(processedDocuments.map((doc) => doc.parentId).filter(Boolean)),
      ] as string[];
      for (const parentId of parentIds) {
        await assertCanCreateUnderParent(ctx, parentId);
      }
      const knowledgeBaseIds = [
        ...new Set(processedDocuments.map((doc) => doc.knowledgeBaseId).filter(Boolean)),
      ] as string[];
      for (const knowledgeBaseId of knowledgeBaseIds) {
        await assertCanCreateInKnowledgeBase(ctx, knowledgeBaseId);
      }

      const createdDocuments = await ctx.documentService.createDocuments(processedDocuments);
      if (ctx.workspaceId) {
        const permissionModel = new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId);
        await Promise.all(
          createdDocuments
            .filter((document) => document.visibility !== 'private')
            .map((document) =>
              permissionModel.setAccessLevel(
                'document',
                document.id,
                DEFAULT_RESOURCE_ACCESS_LEVELS.document,
                ctx.userId,
              ),
            ),
        );
      }
      return createdDocuments;
    }),

  deleteDocument: documentProcedure
    .use(withScopedPermission('document:delete'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const document = await ctx.documentModel.findById(input.id);
      if (!document) throw new TRPCError({ code: 'NOT_FOUND', message: 'Document not found' });
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);

      const result = await ctx.documentService.deleteDocument(input.id);
      if (ctx.workspaceId) {
        await new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId).removeAll(
          'document',
          input.id,
        );
      }
      return result;
    }),

  deleteDocuments: documentProcedure
    .use(withScopedPermission('document:delete'))
    .input(z.object({ ids: z.array(z.string()) }))
    .mutation(async ({ ctx, input }) => {
      const ids = [...new Set(input.ids)];
      const documents = await ctx.documentModel.findByIds(ids);
      const accessibleIds = new Set(documents.map((document) => document.id));
      if (ids.some((id) => !accessibleIds.has(id))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'One or more documents were not found or are not accessible',
        });
      }
      await assertContentsNotInRestrictedKnowledgeBase(ctx, ids);

      const result = await ctx.documentService.deleteDocuments(ids);
      if (ctx.workspaceId) {
        const permissionModel = new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId);
        await Promise.all(ids.map((id) => permissionModel.removeAll('document', id)));
      }
      return result;
    }),

  getDocumentById: documentProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      // KB-scoped documents inherit the KB's public visibility, so direct
      // reads must honor the restricted-KB (member No-access) policy too.
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);
      const found = await getDocumentForViewer(ctx, input.id);
      // Its size against the plan, for the reader's size notice.
      const doc = found ? await withStoredPageSize(found) : found;
      // `source` is a storage key for file-backed documents; sign it so PDF viewers
      // and downloads receive a usable URL. Absolute URLs (web sources) pass through.
      if (
        !doc?.source ||
        (doc.sourceType !== 'file' && !doc.fileId) ||
        /^https?:\/\//i.test(doc.source)
      )
        return doc;
      const fileService = new FileService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      return {
        ...doc,
        source: await fileService.getFileAccessUrl({
          fileId: doc.fileId ?? undefined,
          id: doc.id,
          url: doc.source,
        }),
      };
    }),

  listDocumentHistory: documentProcedure
    .input(listDocumentHistoryInputSchema)
    .query(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.documentId]);
      return ctx.documentService.listDocumentHistory(
        {
          ...input,
          beforeSavedAt: input.beforeSavedAt ? new Date(input.beforeSavedAt) : undefined,
        },
        {
          historySince: getFreeDocumentHistorySince(),
        },
      );
    }),

  getDocumentHistoryItem: documentProcedure
    .input(getDocumentHistoryItemInputSchema)
    .query(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.documentId]);
      return ctx.documentService.getDocumentHistoryItem(input, {
        historySince: getFreeDocumentHistorySince(),
      });
    }),

  compareDocumentHistoryItems: documentProcedure
    .input(compareDocumentHistoryItemsInputSchema)
    .query(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.documentId]);
      return ctx.documentService.compareDocumentHistoryItems(input, {
        historySince: getFreeDocumentHistorySince(),
      });
    }),

  saveDocumentHistory: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(saveDocumentHistoryInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.documentId]);

      const editorData = JSON.parse(input.editorData);
      return ctx.documentService.saveDocumentHistory(
        input.documentId,
        editorData,
        input.saveSource,
        input.lockOwnerId,
      );
    }),

  /**
   * Store a page's live collaboration room as a version (manual save, accepting
   * AI suggestions): the edits are already in the room, so there is no body to
   * send. A page without a live room returns `recorded: false`, and the client
   * saves it the usual way.
   */
  snapshotPageVersion: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(z.object({ documentId: z.string(), saveSource: z.enum(['manual']) }))
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.documentId]);
      if ((await resolvePageAccess(ctx.serverDB, ctx.userId, input.documentId)) !== 'edit') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'No permission to edit this page' });
      }

      const recorded = await snapshotPageThroughRoom(ctx.serverDB, input.documentId, {
        saveSource: input.saveSource,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
        writeSource: 'user',
      });
      return { recorded };
    }),

  /**
   * Leaves a page's room that refuses every edit because the page is past its
   * plan's size limit ("switch to single-writer to trim"). The room is dropped
   * (its edits were never saved) and tells every member to edit the stored body
   * one at a time; a room no longer blocked stays, and the page's size comes back.
   */
  leaveBlockedRoom: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);
      if ((await resolvePageAccess(ctx.serverDB, ctx.userId, input.id)) !== 'edit') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'No permission to edit this page' });
      }
      return leaveBlockedPageRoom(ctx.serverDB, input.id);
    }),

  getFolderBreadcrumb: documentProcedure
    .input(z.object({ slug: z.string() }))
    .query(async ({ ctx, input }) => {
      const chain = [];
      // Folder URLs carry the id; older links still carry the slug.
      let currentFolder =
        (await ctx.documentModel.findBySlug(input.slug)) ??
        (await ctx.documentModel.findById(input.slug));

      // Build chain from current folder to root
      while (currentFolder) {
        chain.unshift({
          id: currentFolder.id,
          name: currentFolder.title || currentFolder.filename || 'Untitled',
          slug: currentFolder.slug || currentFolder.id,
        });

        // Find parent folder
        if (currentFolder.parentId) {
          currentFolder = await ctx.documentModel.findById(currentFolder.parentId);
        } else {
          break;
        }
      }

      return chain;
    }),

  parseDocument: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(
      z.object({
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);
      const lobeDocument = await ctx.documentService.parseDocument(input.id);

      return lobeDocument;
    }),

  parseFileContent: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(
      z.object({
        automatic: z.boolean().optional(),
        id: z.string(),
        skipExist: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);
      return input.automatic
        ? ctx.documentService.parseFile(input.id, undefined, { automatic: true })
        : ctx.documentService.parseFile(input.id);
    }),

  queryDocuments: documentProcedure
    .input(
      z
        .object({
          creator: z.enum(['others', 'self']).optional(),
          current: z.number().optional(),
          fileTypes: z.array(z.string()).optional(),
          pageSize: z.number().max(100).optional(),
          sortBy: z.enum(['createdAt', 'title', 'updatedAt']).optional(),
          sourceTypes: z.array(z.string()).optional(),
          standaloneOnly: z.boolean().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      // KB pages are ordinary workspace-public documents, so listings must
      // drop rows from restricted (member No-access) libraries. The exclusion
      // runs inside the query so pagination and totals stay correct.
      const excludeKnowledgeBaseIds = ctx.workspaceId
        ? await getRestrictedKnowledgeBaseIds(ctx)
        : [];
      return ctx.documentService.queryDocuments({ ...input, excludeKnowledgeBaseIds });
    }),

  acquireDocumentLock: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(z.object({ id: z.string(), ownerId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);

      return input.ownerId
        ? ctx.documentService.acquireDocumentLockWithOwner(input.id, input.ownerId)
        : ctx.documentService.acquireDocumentLock(input.id);
    }),

  getDocumentLock: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(z.object({ id: z.string(), ownerId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);
      return ctx.documentService.getDocumentLock(input.id, input.ownerId);
    }),

  releaseDocumentLock: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(z.object({ id: z.string(), ownerId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      await assertContentsNotInRestrictedKnowledgeBase(ctx, [input.id]);
      if (input.ownerId)
        await ctx.documentService.releaseDocumentLockWithOwner(input.id, input.ownerId);
      else await ctx.documentService.releaseDocumentLock(input.id);
    }),

  updateDocument: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(
      updateDocumentInputSchema.extend({
        /** The agent run editing this document; an edit adds a Work version to that run. */
        operationId: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { operationId, ...updateInput } = input;
      const result = await updateDocumentFromInput(ctx, updateInput);

      // Only a change to what the document says is a new deliverable version;
      // a move or a file-type change is not.
      if (result && (input.content !== undefined || input.title !== undefined)) {
        await registerRunDocumentWork(ctx, {
          changeType: 'updated',
          documentId: input.id,
          operation: await findCreditedOperation(ctx, operationId),
          toolName: 'updateDocument',
        });
      }

      return result;
    }),

  transferDocument: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(
      z.object({
        documentId: z.string(),
        targetAccessLevel: z.enum(['view', 'edit']).optional(),
        targetVisibility: z.enum(['private', 'public']).optional(),
        targetWorkspaceId: z.string().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const doc = await ctx.documentModel.findById(input.documentId);
      if (!doc)
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.ResourceNotFound } },
          code: 'NOT_FOUND',
          message: 'Document not found',
        });

      if (ctx.workspaceId) {
        await assertCanPerformResourceAction({
          action: 'transfer',
          db: ctx.serverDB,
          resourceId: input.documentId,
          resourceType: 'document',
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
      }

      if (input.targetWorkspaceId === (ctx.workspaceId ?? null)) {
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.SameWorkspace } },
          code: 'BAD_REQUEST',
          message: 'Cannot transfer document to the same workspace',
        });
      }

      if (input.targetWorkspaceId) {
        const canWriteTarget = await hasWorkspaceScopedPermission({
          action: 'DOCUMENT_CREATE',
          db: ctx.serverDB,
          userId: ctx.userId,
          workspaceId: input.targetWorkspaceId,
        });
        if (!canWriteTarget) {
          throw new TRPCError({
            cause: { data: { code: TransferErrorCode.TargetNoWriteAccess } },
            code: 'FORBIDDEN',
            message: 'No write access to target workspace',
          });
        }
      }

      const additionalSize = await ctx.documentModel.countFileUsageInSubtree(input.documentId);
      await businessFileTransferStorageCheck({
        additionalSize,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });
      await assertPersonalDocumentTransferWithinCountLimit({
        getAddingCount: async () =>
          (await ctx.documentModel.countAuthoredDocumentsInSubtree?.(input.documentId)) ?? 0,
        getCurrentCount: async () =>
          (await new DocumentModel(ctx.serverDB, ctx.userId).countPersonalAuthoredDocuments?.()) ??
          0,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });

      // The transfer rehomes every descendant document, anchored file, comment,
      // and like. A non-owner member may transfer their own root only when the
      // entire subtree is theirs; workspace owners retain the administrative
      // override. The check runs INSIDE the transfer transaction (after the
      // subtree rows are locked) so content committed between any preflight and
      // the transfer cannot slip past the guard.
      let result: Awaited<ReturnType<typeof ctx.documentModel.transferTo>>;
      try {
        result = await ctx.documentModel.transferTo(
          input.documentId,
          input.targetWorkspaceId,
          ctx.userId,
          input.targetVisibility,
          { forbidForeignRows: isWorkspaceNonOwner(ctx) },
        );
      } catch (error) {
        if (error instanceof Error && error.message === DOCUMENT_TRANSFER_FOREIGN_ROWS) {
          throw new TRPCError({
            cause: { data: { code: TransferErrorCode.OwnerOnly } },
            code: 'FORBIDDEN',
            message:
              "Only workspace owners can transfer a document tree containing others' content",
          });
        }
        throw error;
      }
      if (ctx.workspaceId) {
        const sourcePermissionModel = new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId);
        await Promise.all(
          result.documentIds.map((id) => sourcePermissionModel.removeAll('document', id)),
        );
      }
      if (ctx.workspaceId && !input.targetWorkspaceId) dropPageRooms(result.documentIds);
      if (input.targetWorkspaceId && input.targetVisibility === 'public') {
        const targetPermissionModel = new ResourcePermissionModel(
          ctx.serverDB,
          input.targetWorkspaceId,
        );
        await Promise.all(
          result.documentIds.map((id) =>
            targetPermissionModel.setAccessLevel(
              'document',
              id,
              input.targetAccessLevel ?? DEFAULT_RESOURCE_ACCESS_LEVELS.document,
              ctx.userId,
            ),
          ),
        );
      }
      return result;
    }),

  /**
   * Publish one private document into the workspace. Thin wrapper
   * around `setDocumentVisibility({ id, visibility: 'public' })`; kept for
   * backwards compatibility with existing callers.
   */
  publishDocumentToWorkspace: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(z.object({ accessLevel: z.enum(['view', 'edit']).optional(), id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Same guard as the sibling `setDocumentVisibility` — publishing is a
      // visibility change and stays creator-only.
      if (ctx.workspaceId) {
        const doc = await ctx.documentModel.findById(input.id);
        if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Document not found' });

        await assertCanPerformResourceAction({
          action: 'changeVisibility',
          db: ctx.serverDB,
          grantedPermissions: (ctx as { workspacePermissionCodes?: string[] })
            .workspacePermissionCodes,
          meta: {
            userId: doc.userId,
            visibility: doc.visibility,
            workspaceId: doc.workspaceId,
          },
          resourceId: input.id,
          resourceType: 'document',
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
      }

      const result = await ctx.documentService.publishToWorkspace(input.id);
      if (ctx.workspaceId) {
        const permissionModel = new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId);
        // A level staged on the permission page while the document was still
        // private must survive publishing — only fall back to the default
        // when neither an explicit input nor a staged row exists.
        const staged = await permissionModel.getAccessLevel('document', input.id);
        await permissionModel.setAccessLevel(
          'document',
          input.id,
          input.accessLevel ?? staged ?? DEFAULT_RESOURCE_ACCESS_LEVELS.document,
          ctx.userId,
        );
      }
      return result;
    }),

  /**
   * Toggle one document's workspace visibility. Documents do not inherit from
   * their parent, so children are deliberately left unchanged.
   */
  setDocumentVisibility: documentProcedure
    .use(withScopedPermission('document:update'))
    .input(
      z.object({
        id: z.string(),
        accessLevel: z.enum(['view', 'edit']).optional(),
        visibility: z.enum(['private', 'public']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.workspaceId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Document visibility only applies inside a workspace',
        });
      }

      const doc = await ctx.documentModel.findById(input.id);
      if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Document not found' });

      await assertCanPerformResourceAction({
        action: 'changeVisibility',
        db: ctx.serverDB,
        grantedPermissions: (ctx as { workspacePermissionCodes?: string[] })
          .workspacePermissionCodes,
        meta: {
          userId: doc.userId,
          visibility: doc.visibility,
          workspaceId: doc.workspaceId,
        },
        resourceId: input.id,
        resourceType: 'document',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });

      const permissionModel = new ResourcePermissionModel(ctx.serverDB, ctx.workspaceId);
      if (doc.visibility === input.visibility) {
        const accessLevel =
          input.visibility === 'public'
            ? (input.accessLevel ??
              (await permissionModel.getEffectiveAccessLevel('document', input.id)))
            : 'edit';
        if (input.visibility === 'public' && input.accessLevel) {
          await permissionModel.setAccessLevel('document', input.id, input.accessLevel, ctx.userId);
        }
        return {
          ...buildResourcePermissionState({
            accessLevel,
            canManage: true,
            creatorId: doc.userId,
            visibility: input.visibility,
          }),
          documentIds: [input.id],
        };
      }

      const result = await ctx.documentService.setVisibility(input.id, input.visibility);
      // A level staged on the permission page while the document was still
      // private must survive publishing — only fall back to the default when
      // neither an explicit input nor a staged row exists.
      const staged =
        input.visibility === 'public'
          ? await permissionModel.getAccessLevel('document', input.id)
          : null;
      const accessLevel =
        input.visibility === 'private'
          ? 'edit'
          : (input.accessLevel ?? staged ?? DEFAULT_RESOURCE_ACCESS_LEVELS.document);
      if (input.visibility === 'private') {
        await permissionModel.removeAll('document', input.id);
      } else {
        await permissionModel.setAccessLevel('document', input.id, accessLevel, ctx.userId);
      }
      return {
        ...buildResourcePermissionState({
          accessLevel,
          canManage: true,
          creatorId: doc.userId,
          visibility: input.visibility,
        }),
        ...result,
      };
    }),

  copyDocumentToWorkspace: documentProcedure
    .use(withScopedPermission('document:create'))
    .input(
      z.object({
        documentId: z.string(),
        targetVisibility: z.enum(['private', 'public']).optional(),
        targetWorkspaceId: z.string().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const doc = await ctx.documentModel.findById(input.documentId);
      if (!doc)
        throw new TRPCError({
          cause: { data: { code: TransferErrorCode.ResourceNotFound } },
          code: 'NOT_FOUND',
          message: 'Document not found',
        });

      if (input.targetWorkspaceId) {
        const canWriteTarget = await hasWorkspaceScopedPermission({
          action: 'DOCUMENT_CREATE',
          db: ctx.serverDB,
          userId: ctx.userId,
          workspaceId: input.targetWorkspaceId,
        });
        if (!canWriteTarget) {
          throw new TRPCError({
            cause: { data: { code: TransferErrorCode.TargetNoWriteAccess } },
            code: 'FORBIDDEN',
            message: 'No write access to target workspace',
          });
        }
      }

      const additionalSize = await ctx.documentModel.countFileUsageInSubtree(input.documentId);
      await businessFileTransferStorageCheck({
        additionalSize,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });
      await assertPersonalDocumentTransferWithinCountLimit({
        getAddingCount: async () =>
          (await ctx.documentModel.countAuthoredDocumentsInSubtree?.(input.documentId)) ?? 0,
        getCurrentCount: async () =>
          (await new DocumentModel(ctx.serverDB, ctx.userId).countPersonalAuthoredDocuments?.()) ??
          0,
        targetUserId: ctx.userId,
        targetWorkspaceId: input.targetWorkspaceId,
      });

      return ctx.documentModel.copyToWorkspace(
        input.documentId,
        input.targetWorkspaceId,
        ctx.userId,
        input.targetVisibility,
        { copyStoredBody },
      );
    }),
});
