import { ConnectorModel } from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { MessageModel } from '@/database/models/message';
import { PluginModel } from '@/database/models/plugin';
import type { LobeChatDatabase } from '@/database/type';

import { AgentDocumentsService } from '../agentDocuments';
import { ComposioService } from '../composio';

/** Bind all readers to one scope. The commit phase must never reach
 * back into the outer pool while it holds a transaction connection. */
export function planServices(
  scope: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  includeShareVisitor: boolean,
) {
  const { db, userId, workspaceId } = scope;
  return {
    ...scope,
    senderTopic: includeShareVisitor,
    agentDocumentsService: new AgentDocumentsService(db, userId, workspaceId),
    composioService: new ComposioService(scope),
    connectorModel: new ConnectorModel(db, userId, workspaceId),
    connectorToolModel: new ConnectorToolModel(db, userId, workspaceId, { agentRun: true }),
    messageModel: new MessageModel(db, userId, workspaceId, undefined, { includeShareVisitor }),
    pluginModel: new PluginModel(db, userId, workspaceId),
  };
}
