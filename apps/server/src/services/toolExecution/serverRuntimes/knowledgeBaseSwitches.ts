import { KnowledgeBaseIdentifier } from '@lobechat/builtin-tool-knowledge-base';
import type { KnowledgeBaseExecutionRuntime } from '@lobechat/builtin-tool-knowledge-base/executionRuntime';

import { ConnectorToolPermission } from '@/database/schemas';
import { getConnectorToolPermission } from '@/libs/mcp/connectorPermissionCheck';

import type { ToolExecutionContext } from '../types';

/**
 * The knowledge-base APIs that have no name of their own in the merged tool: `listDocuments`,
 * `readDocument`, `createDocument` and the edits reach them for documents of other libraries.
 */
const SHARED_APIS = {
  createDocument: 'Creating documents in',
  readKnowledge: 'Reading from',
  updateDocument: 'Changing documents in',
  viewKnowledgeBase: 'Browsing',
} as const;

/**
 * Keeps what the user turned off on the knowledge-base tool off when the merged tool gets there
 * through an API it shares with the agent's own documents. The dispatch gate cannot tell: it sees
 * the shared API, which must keep working in the agent's own library.
 */
export const withKnowledgeBaseSwitches = (
  runtime: KnowledgeBaseExecutionRuntime,
  { agentId, serverDB, topicId, userId, workspaceId }: ToolExecutionContext,
): KnowledgeBaseExecutionRuntime => {
  if (!serverDB || !userId) return runtime;

  for (const api of Object.keys(SHARED_APIS) as (keyof typeof SHARED_APIS)[]) {
    const run = runtime[api].bind(runtime) as (
      ...args: unknown[]
    ) => ReturnType<KnowledgeBaseExecutionRuntime[typeof api]>;

    runtime[api] = async (...args: unknown[]) => {
      const permission = await getConnectorToolPermission(
        serverDB,
        userId,
        KnowledgeBaseIdentifier,
        api,
        workspaceId,
        { agentId, topicId },
      );
      if (permission !== ConnectorToolPermission.disabled) return run(...args);

      return {
        content: `${SHARED_APIS[api]} knowledge bases has been turned off by the user, so this only works in your own library. Tell the user it can be turned back on in Settings > Connectors.`,
        success: false,
      };
    };
  }

  return runtime;
};
