import {
  type DocumentLoadRule,
  isLoadRuleRegexpSupported,
  LOAD_RULE_REGEXP_UNSUPPORTED_MESSAGE,
} from '@lobechat/agent-templates';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import {
  AgentDocumentsExecutionRuntime,
  type AgentDocumentsRuntimeService,
} from '@lobechat/builtin-tool-agent-documents/executionRuntime';
import {
  LIBRARY_RUNTIME_WORDING,
  LibraryExecutionRuntime,
} from '@lobechat/builtin-tool-agent-documents/libraryRuntime';
import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { TRPCError } from '@trpc/server';

import { type AgentDocumentListItem, AgentDocumentModel } from '@/database/models/agentDocuments';
import { TaskModel } from '@/database/models/task';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { resolveConversationDocumentScope } from '@/server/services/agentDocuments/conversationScope';
import { createDocumentWorkRegistrar } from '@/server/services/agentDocuments/documentWork';
import {
  explainMissingDocument,
  resolveParentOrRoot,
} from '@/server/services/agentDocuments/missingDocument';
import { findRevokedDocumentReads } from '@/server/services/agentDocuments/revokedReads';
import { emitAgentDocumentToolOutcomeSafely } from '@/server/services/agentDocuments/toolOutcome';
import { emitChange, scopeRecipients } from '@/server/services/realtime';

import { createKnowledgeBaseRuntime } from './knowledgeBase';
import { withKnowledgeBaseSwitches } from './knowledgeBaseSwitches';
import { resolveTaskWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';

const toListedDocument = (d: AgentDocumentListItem, childCounts: Map<string, number>) => ({
  childCount: childCounts.get(d.documentId) ?? 0,
  documentId: d.documentId,
  filename: d.filename,
  fileType: d.fileType,
  id: d.id,
  parentId: d.parentId,
  title: d.title,
  updatedAt: d.updatedAt,
});

export const agentDocumentsRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId || !context.serverDB) {
      throw new Error('userId and serverDB are required for Agent Documents execution');
    }

    const db = context.serverDB;
    const userId = context.userId;
    if (context.agentShareVisitor && !context.topicId) {
      throw new Error('topicId is required for Agent Share document execution');
    }

    const shareTopicId = context.agentShareVisitor ? context.topicId : undefined;
    const documentAccessScope = resolveConversationDocumentScope({
      agentShareVisitor: context.agentShareVisitor,
      botContext: context.botContext,
      topicId: shareTopicId,
    });
    const { taskId } = context;
    // Resolve and validate the task-derived scope once, before any document
    // read or write. Even when the pipeline supplied workspaceId, a task that
    // was trashed after dispatch or belongs to another scope must fail closed.
    let workspaceIdPromise: Promise<string | undefined> | undefined;
    const resolveWorkspaceId = () =>
      (workspaceIdPromise ??= resolveTaskWorkspaceId(db, taskId, context.workspaceId));
    let servicePromise: Promise<AgentDocumentsService> | undefined;
    const getService = () =>
      (servicePromise ??= resolveWorkspaceId().then(
        (workspaceId) =>
          new AgentDocumentsService(
            db,
            userId,
            workspaceId,
            context.agentVisibility,
            documentAccessScope,
          ),
      ));
    let workRegistrarPromise: Promise<ReturnType<typeof createDocumentWorkRegistrar>> | undefined;
    const getWorkRegistrar = () =>
      (workRegistrarPromise ??= resolveWorkspaceId().then((workspaceId) =>
        createDocumentWorkRegistrar({
          db,
          logPrefix: '[agentDocumentsRuntime]',
          userId,
          workspaceId,
        }),
      ));
    const emitDocumentOutcome = async (input: {
      agentId?: string;
      agentDocumentId?: string;
      apiName: string;
      errorReason?: string;
      hintIsSkill?: boolean;
      relation?: string;
      status: 'failed' | 'succeeded';
      summary: string;
      toolAction: string;
    }) => {
      await emitAgentDocumentToolOutcomeSafely({
        agentDocumentId: input.agentDocumentId,
        agentId: input.agentId ?? context.agentId,
        apiName: input.apiName,
        errorReason: input.errorReason,
        hintIsSkill: input.hintIsSkill,
        messageId: context.messageId,
        operationId: context.operationId,
        relation: input.relation,
        status: input.status,
        summary: input.summary,
        taskId: context.taskId,
        toolAction: input.toolAction,
        toolCallId: context.toolCallId,
        topicId: context.topicId,
        userId,
      });
    };

    const withDocumentOutcome = async <T>(
      input: {
        agentId?: string;
        getAgentDocumentId?: (result: T) => string | undefined;
        apiName: string;
        hintIsSkill?: boolean;
        relation: string;
        summary: string;
        toolAction: string;
      },
      operation: () => Promise<T>,
    ) => {
      try {
        const result = await operation();
        // Every write of this runtime passes here: views listing the agent's documents re-read.
        emitChange(
          REALTIME_USER_TOPICS.agentDocs,
          scopeRecipients({ db, userId, workspaceId: await resolveWorkspaceId() }),
        );
        await emitDocumentOutcome({
          agentId: input.agentId,
          agentDocumentId: input.getAgentDocumentId?.(result),
          apiName: input.apiName,
          hintIsSkill: input.hintIsSkill,
          relation: input.relation,
          status: 'succeeded',
          summary: input.summary,
          toolAction: input.toolAction,
        });
        return result;
      } catch (error) {
        await emitDocumentOutcome({
          agentId: input.agentId,
          apiName: input.apiName,
          errorReason: (error as Error).message,
          hintIsSkill: input.hintIsSkill,
          relation: input.relation,
          status: 'failed',
          summary: `${input.summary} failed.`,
          toolAction: input.toolAction,
        });
        throw error;
      }
    };

    const pinToTask = async <T extends { documentId?: string } | undefined>(doc: T): Promise<T> => {
      if (taskId && doc?.documentId) {
        const taskModel = new TaskModel(db, userId, await resolveWorkspaceId());
        await taskModel.pinDocument(taskId, doc.documentId, 'agent');
      }
      return doc;
    };

    // Work registration is now manifest-driven: each mutating API declares a
    // `work` config in the agent-documents manifest and stamps a uniform identity
    // block into its result `state`. The tool-execution dispatch layer resolves
    // the Work intent from that config + state (see `resolveBuiltinToolWorkIntent`
    // / `stashBuiltinToolWorkIntent`), so this runtime no longer emits intents
    // imperatively via `context.onWorkRegistration`.

    const documents: AgentDocumentsRuntimeService = {
      copyDocument: async ({ agentId, id, newTitle }) => {
        const doc = await pinToTask(
          await withDocumentOutcome(
            {
              agentId,
              apiName: 'copyDocument',
              getAgentDocumentId: (result) => result?.id,
              relation: 'created',
              summary: 'Agent documents copied a document.',
              toolAction: 'copy',
            },
            async () =>
              (await getService()).copyDocumentById(id, newTitle, agentId, {
                createdByAgentId: agentId,
              }),
          ),
        );
        return doc;
      },
      createDocument: async ({ agentId, content, hintIsSkill, parentId, title }) => {
        const doc = await pinToTask(
          await withDocumentOutcome(
            {
              agentId,
              apiName: 'createDocument',
              getAgentDocumentId: (result) => result?.id,
              hintIsSkill,
              relation: 'created',
              summary: 'Agent documents created a document.',
              toolAction: 'create',
            },
            async () => {
              const service = await getService();
              if (shareTopicId)
                return service.createForTopic(agentId, title, content, shareTopicId, {
                  createdByAgentId: agentId,
                });

              const parent = await resolveParentOrRoot(service, agentId, parentId);
              const created = await service.createDocument(agentId, title, content, {
                createdByAgentId: agentId,
                hintIsSkill,
                parentId: parent.parentId,
              });
              return parent.problem ? { ...created, parentProblem: parent.problem } : created;
            },
          ),
        );
        return doc;
      },
      createTopicDocument: async ({ agentId, content, hintIsSkill, parentId, title, topicId }) => {
        const doc = await pinToTask(
          await withDocumentOutcome(
            {
              agentId,
              apiName: 'createTopicDocument',
              getAgentDocumentId: (result) => result?.id,
              hintIsSkill,
              relation: 'created',
              summary: 'Agent documents created a topic document.',
              toolAction: 'create',
            },
            async () => {
              const service = await getService();
              if (shareTopicId)
                return service.createForTopic(agentId, title, content, shareTopicId, {
                  createdByAgentId: agentId,
                });

              const parent = await resolveParentOrRoot(service, agentId, parentId);
              const created = await service.createForTopic(agentId, title, content, topicId, {
                createdByAgentId: agentId,
                hintIsSkill,
                parentId: parent.parentId,
              });
              return parent.problem ? { ...created, parentProblem: parent.problem } : created;
            },
          ),
        );
        return doc;
      },
      createFolder: async ({ agentId, parentId, title }) => {
        if (shareTopicId) throw new Error('Creating folders is not available to share visitors');

        return withDocumentOutcome(
          {
            agentId,
            apiName: 'createFolder',
            getAgentDocumentId: (result) => result.folder.id,
            relation: 'created',
            summary: 'Agent documents created a folder.',
            toolAction: 'create',
          },
          async () =>
            (await getService()).createFolder(agentId, title, parentId, {
              createdByAgentId: agentId,
            }),
        );
      },
      listDocuments: async ({ agentId, parentId, sourceType }) => {
        const service = await getService();
        // Agents discover archived tool results via this path (see
        // `excludeArchivedToolResults`), so keep the `.tool-results` archive visible.
        const docs = shareTopicId
          ? await service.listDocumentsForTopic(agentId, shareTopicId, sourceType, {
              includeArchivedToolResults: true,
            })
          : await service.listDocuments(agentId, sourceType, {
              includeArchivedToolResults: true,
              parentId,
            });
        const childCounts = await service.countChildren(agentId);
        return docs.map((d) => toListedDocument(d, childCounts));
      },
      listTopicDocuments: async ({ agentId, parentId, sourceType, topicId }) => {
        const service = await getService();
        const docs = await service.listDocumentsForTopic(
          agentId,
          shareTopicId ?? topicId,
          sourceType,
          {
            includeArchivedToolResults: true,
          },
        );
        const childCounts = await service.countChildren(agentId);
        if (!parentId) return docs.map((d) => toListedDocument(d, childCounts));

        // Topic listing joins through topic associations rather than the agent
        // folder tree, so the parent filter is applied in-memory here.
        const parent = await service.resolveParent(agentId, parentId);
        return docs
          .filter((d) => d.parentId === parent.documentId)
          .map((d) => toListedDocument(d, childCounts));
      },
      moveDocuments: async ({ agentId, ids, parentId }) => {
        if (shareTopicId) throw new Error('Moving documents is not available to share visitors');

        return withDocumentOutcome(
          {
            agentId,
            apiName: 'moveDocuments',
            relation: 'updated',
            summary: `Agent documents moved ${ids.length} document(s).`,
            toolAction: 'move',
          },
          async () => (await getService()).moveDocuments(agentId, ids, parentId),
        );
      },
      modifyNodes: async ({ agentId, id, operations }) => {
        const doc = await withDocumentOutcome(
          {
            agentId,
            apiName: 'modifyNodes',
            getAgentDocumentId: () => id,
            relation: 'updated',
            summary: 'Agent documents modified document nodes.',
            toolAction: 'edit',
          },
          async () => (await getService()).modifyDocumentNodesById(id, operations, agentId),
        );
        return doc;
      },
      readDocument: async ({ agentId, id }) =>
        (await getService()).getDocumentSnapshotById(id, agentId),
      removeDocument: ({ agentId, id, withChildren }) =>
        withDocumentOutcome(
          {
            agentId,
            apiName: 'removeDocument',
            getAgentDocumentId: () => id,
            relation: 'removed',
            summary: 'Agent documents removed a document.',
            toolAction: 'remove',
          },
          async () => (await getService()).removeDocumentById(id, agentId, { withChildren }),
        ),
      renameDocument: async ({ agentId, id, newTitle }) => {
        const doc = await withDocumentOutcome(
          {
            agentId,
            apiName: 'renameDocument',
            getAgentDocumentId: () => id,
            relation: 'updated',
            summary: 'Agent documents renamed a document.',
            toolAction: 'rename',
          },
          async () => (await getService()).renameDocumentById(id, newTitle, agentId),
        );
        return doc;
      },
      replaceDocumentContent: async ({ agentId, content, id }) => {
        const doc = await withDocumentOutcome(
          {
            agentId,
            apiName: 'replaceDocumentContent',
            getAgentDocumentId: () => id,
            relation: 'updated',
            summary: 'Agent documents replaced document content.',
            toolAction: 'replace',
          },
          async () => (await getService()).replaceDocumentContentById(id, content, agentId),
        );
        return doc;
      },
      updateLoadRule: ({ agentId, id, rule }) =>
        withDocumentOutcome(
          {
            agentId,
            apiName: 'updateLoadRule',
            getAgentDocumentId: () => id,
            relation: 'updated',
            summary: 'Agent documents updated a load rule.',
            toolAction: 'update',
          },
          async () => {
            // Server-executed tools skip the router's input schema, so the
            // pattern is checked here with the same rule.
            if (rule.regexp && !isLoadRuleRegexpSupported(rule.regexp)) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: LOAD_RULE_REGEXP_UNSUPPORTED_MESSAGE,
              });
            }

            return (await getService()).updateLoadRuleById(
              id,
              { ...rule, rule: rule.rule as DocumentLoadRule | undefined },
              agentId,
            );
          },
        ),
    };

    // A visitor works in the documents of this share and topic; no other library exists for them.
    if (context.agentShareVisitor)
      return new AgentDocumentsExecutionRuntime(documents, { documentReadonly: true });

    return new LibraryExecutionRuntime(
      documents,
      () =>
        withKnowledgeBaseSwitches(
          createKnowledgeBaseRuntime(context, LIBRARY_RUNTIME_WORDING),
          context,
        ),
      {
        explainMissingDocument: async ({ agentId, id }) =>
          explainMissingDocument(
            new AgentDocumentModel(db, userId, await resolveWorkspaceId(), documentAccessScope),
            agentId,
            id,
          ),
        getDocumentUrl: async ({ agentId, documentId }) =>
          (await getWorkRegistrar()).buildRegisteredDocumentUrl(agentId, documentId),
        getLibraryDocumentUrl: async ({ documentId, knowledgeBaseId }) =>
          (await getWorkRegistrar()).buildKnowledgeBaseDocumentUrl(knowledgeBaseId, documentId),
        // Deleted from this agent, turned off for it or private to its owner, and in no knowledge base of the user.
        isReadableElsewhere: async ({ agentId, id }) => {
          const model = new AgentDocumentModel(
            db,
            userId,
            await resolveWorkspaceId(),
            documentAccessScope,
          );
          const { documentIds } = await findRevokedDocumentReads(model, agentId, [id]);
          return !documentIds.includes(id);
        },
      },
    );
  },
  identifier: AgentDocumentsIdentifier,
};
