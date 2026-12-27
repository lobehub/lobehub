import { NotebookIdentifier } from '@lobechat/builtin-tool-notebook';
import { NotebookExecutionRuntime } from '@lobechat/builtin-tool-notebook/executionRuntime';

import { NotebookRuntimeService } from '@/server/services/notebook';

import { resolvePrivateDocuments } from './hidePrivateDocuments';
import { type ServerRuntimeRegistration } from './types';

/**
 * Notebook Server Runtime
 * Per-request runtime (needs serverDB, userId, topicId)
 */
export const notebookRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId || !context.serverDB) {
      throw new Error('userId and serverDB are required for Notebook execution');
    }

    const notebookService = new NotebookRuntimeService({
      agentId: context.agentId,
      callerAgentVisibility: context.agentVisibility,
      serverDB: context.serverDB,
      userId: context.userId,
      workspaceId: context.workspaceId,
    });

    const privateDocuments = resolvePrivateDocuments(context);
    if (!privateDocuments) return new NotebookExecutionRuntime(notebookService);

    return new NotebookExecutionRuntime({
      ...notebookService,
      // Updating and deleting look the document up here first, so this covers them too.
      getDocument: async (id) =>
        (await privateDocuments.list([id])).length > 0
          ? undefined
          : notebookService.getDocument(id),
    });
  },
  identifier: NotebookIdentifier,
};
