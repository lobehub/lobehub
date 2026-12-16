import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { WebBrowsingExecutionRuntime } from '@lobechat/builtin-tool-web-browsing/executionRuntime';

import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { SearchService } from '@/server/services/search';
import { getUserChannelPreferences } from '@/server/services/search/userChannels';
import { WebBrowsingDocumentService } from '@/server/services/webBrowsing';

import { type ServerRuntimeRegistration } from './types';

export const webBrowsingRuntime: ServerRuntimeRegistration = {
  factory: async (context) => {
    const { agentId, agentVisibility, serverDB, topicId, userId, workspaceId } = context;

    // Seed the search service with the caller's ordered channel preferences.
    // Only reachable when both userId and serverDB are present; otherwise the
    // service falls back to the server default channel order.
    const userChannels =
      userId && serverDB ? await getUserChannelPreferences(serverDB, userId) : undefined;

    return new WebBrowsingExecutionRuntime({
      canUseBrowserSkill: Boolean(context.deviceCapable),
      documentService:
        userId && serverDB && topicId
          ? {
              createDocument: async (params) => {
                const service = new WebBrowsingDocumentService(
                  serverDB,
                  userId,
                  workspaceId,
                  agentVisibility,
                );
                const doc = await service.upsertCrawledDocument({ ...params, topicId });
                // A visitor's run executes as the owner, but its sources belong to that topic only.
                if (agentId && !context.agentShareVisitor) {
                  const documents = new AgentDocumentsService(
                    serverDB,
                    userId,
                    workspaceId,
                    agentVisibility,
                  );
                  await documents.associateDocument(agentId, doc.id);
                }
                return doc;
              },
            }
          : undefined,
      searchService: new SearchService({ userChannels }),
    });
  },
  identifier: WebBrowsingManifest.identifier,
};
