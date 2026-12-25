import { WebBrowsingApiName, WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { WebBrowsingExecutionRuntime } from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import { agentShareDocumentAccessScope, ordinaryDocumentAccessScope } from '@lobechat/types';

import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { isShareBlockedBuiltinDispatch } from '@/server/services/aiAgent/shareGate';
import { SearchService } from '@/server/services/search';
import { getUserChannelPreferences } from '@/server/services/search/userChannels';
import { WebBrowsingDocumentService } from '@/server/services/webBrowsing';

import { type ServerRuntimeRegistration } from './types';

export const webBrowsingRuntime: ServerRuntimeRegistration = {
  factory: async (context) => {
    const { agentId, agentShareVisitor, agentVisibility, serverDB, topicId, userId, workspaceId } =
      context;
    const { identifier } = WebBrowsingManifest;
    const manifest = context.toolManifestMap[identifier] ?? WebBrowsingManifest;
    const canCrawlSinglePage =
      manifest.api.some(({ name }) => name === WebBrowsingApiName.crawlSinglePage) &&
      (!agentShareVisitor ||
        !isShareBlockedBuiltinDispatch(
          agentShareVisitor,
          identifier,
          WebBrowsingApiName.crawlSinglePage,
        ));

    // Seed the search service with the caller's ordered channel preferences.
    // Only reachable when both userId and serverDB are present; otherwise the
    // service falls back to the server default channel order.
    const userChannels =
      userId && serverDB ? await getUserChannelPreferences(serverDB, userId) : undefined;

    return new WebBrowsingExecutionRuntime({
      canCrawlSinglePage,
      canUseBrowserSkill: Boolean(context.deviceCapable),
      documentService:
        userId && serverDB && topicId
          ? {
              createDocument: async (params) => {
                // Visitor runs execute as the owner. Both the URL lookup and the agent binding
                // must use the same scope as Agent Documents list/read.
                const documentAccessScope = agentShareVisitor
                  ? agentShareDocumentAccessScope({
                      shareId: agentShareVisitor.shareId,
                      topicId,
                      visitorUserId: agentShareVisitor.visitorUserId,
                    })
                  : ordinaryDocumentAccessScope;
                const service = new WebBrowsingDocumentService(
                  serverDB,
                  userId,
                  workspaceId,
                  agentVisibility,
                  documentAccessScope,
                );
                const doc = await service.upsertCrawledDocument({ ...params, agentId, topicId });
                if (agentId) {
                  const documents = new AgentDocumentsService(
                    serverDB,
                    userId,
                    workspaceId,
                    agentVisibility,
                    documentAccessScope,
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
