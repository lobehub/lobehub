import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { WebBrowsingExecutionRuntime } from '@lobechat/builtin-tool-web-browsing/executionRuntime';

import { SearchService } from '@/server/services/search';
import { getUserChannelPreferences } from '@/server/services/search/userChannels';
import { WebBrowsingDocumentService } from '@/server/services/webBrowsing';

import { type ServerRuntimeRegistration } from './types';

export const webBrowsingRuntime: ServerRuntimeRegistration = {
  factory: async (context) => {
    const { agentVisibility, serverDB, topicId, userId } = context;
    const canSaveTopicDocuments = Boolean(userId && serverDB && topicId);

    // Seed the search service with the caller's ordered channel preferences.
    // Only reachable when both userId and serverDB are present; otherwise the
    // service falls back to the server default channel order.
    const userChannels =
      userId && serverDB ? await getUserChannelPreferences(serverDB, userId) : undefined;

    return new WebBrowsingExecutionRuntime({
      canUseBrowserSkill: Boolean(context.deviceCapable),
      documentService: canSaveTopicDocuments
        ? {
            createDocument: async (params) => {
              // Same service the client trpc procedure uses — dedupe by URL,
              // short-circuit on byte-identical content, write a history
              // snapshot when content actually changed, and bind exclusively to
              // the current topic (`topic_documents`) rather than `agent_documents`
              // so crawled web pages never bloat the agent's cross-topic index.
              const service = new WebBrowsingDocumentService(
                serverDB!,
                userId!,
                context.workspaceId,
                agentVisibility,
              );
              return service.upsertCrawledDocument({ ...params, topicId });
            },
          }
        : undefined,
      searchService: new SearchService({ userChannels }),
    });
  },
  identifier: WebBrowsingManifest.identifier,
};
