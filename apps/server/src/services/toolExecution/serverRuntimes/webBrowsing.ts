import {
  buildImageRefCandidates,
  IMAGE_TO_IMAGE_MAX_BYTES,
  matchImageRef,
  resolveCurrentUserMessageId,
  WebBrowsingApiName,
  WebBrowsingManifest,
} from '@lobechat/builtin-tool-web-browsing';
import { WebBrowsingExecutionRuntime } from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import {
  agentShareDocumentAccessScope,
  ordinaryDocumentAccessScope,
  ordinaryFileAccessScope,
} from '@lobechat/types';

import { isShareBlockedBuiltinDispatch } from '@/business/server/agent-share/gate';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { FileService } from '@/server/services/file';
import { SearchService } from '@/server/services/search';
import { getUserChannelPreferences } from '@/server/services/search/userChannels';
import { WebBrowsingDocumentService } from '@/server/services/webBrowsing';

import { createWebImageResolver, sniffImageMediaType } from './storeWebImages';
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
    const resolveImageRef = async (ref: string): Promise<{ url?: string; base64?: string }> => {
      if (agentShareVisitor) {
        throw new Error(
          'Image attachment references are unavailable to share visitors. Provide a public image.url instead.',
        );
      }
      if (!serverDB || !userId) {
        throw new Error(
          'Unable to resolve image.ref without server database access; provide a public image.url instead.',
        );
      }

      if (!topicId && !context.threadId && !context.groupId) {
        throw new Error(
          'Unable to resolve image.ref without the current topic, thread, or group context; provide a public image.url instead.',
        );
      }

      const messageModel = new MessageModel(serverDB, userId, workspaceId);
      const messages = await messageModel.query({
        ...(context.groupId ? { groupId: context.groupId } : {}),
        ...(topicId ? { topicId } : {}),
        ...(context.threadId ? { threadId: context.threadId } : {}),
      });
      const candidate = matchImageRef({
        currentMessageId: resolveCurrentUserMessageId(messages, context.messageId),
        messages,
        ref,
      });

      if (!candidate) {
        const availableRefs = [
          ...new Set(buildImageRefCandidates(messages).map((item) => item.ref)),
        ];
        throw new Error(
          `Image ref "${ref}" was not found. Available refs: ${availableRefs.length > 0 ? availableRefs.join(', ') : '(none)'}`,
        );
      }

      const fileId = candidate.item.id;
      const fileService = new FileService(serverDB, userId, workspaceId);

      if (fileId) {
        const fileModel = new FileModel(serverDB, userId, workspaceId);
        const file = await fileModel.findById(fileId, {
          accessScope: ordinaryFileAccessScope,
        });
        if (!file) {
          throw new Error(`Image ref "${ref}" is not accessible in this scope.`);
        }

        const bytes = await fileService.getFileByteArray(file.url, {
          maxBytes: IMAGE_TO_IMAGE_MAX_BYTES,
        });
        const buffer = Buffer.from(bytes);
        if (!sniffImageMediaType(buffer)) {
          throw new Error(`Image ref "${ref}" does not point to a supported image file.`);
        }

        return { base64: buffer.toString('base64') };
      }

      const externalUrl = candidate.item.url?.trim();
      let parsedUrl: URL | undefined;
      if (externalUrl) {
        try {
          parsedUrl = new URL(externalUrl);
        } catch {
          parsedUrl = undefined;
        }
      }

      if (
        !externalUrl ||
        !parsedUrl ||
        (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
        parsedUrl.username ||
        parsedUrl.password
      ) {
        throw new Error(
          `Image ref "${ref}" has no accessible image file. Provide a public http(s) image.url instead.`,
        );
      }

      return { url: externalUrl };
    };

    return new WebBrowsingExecutionRuntime({
      canCrawlSinglePage,
      canUseBrowserSkill: Boolean(context.deviceCapable),
      resolveImageRef,
      resolveImages: createWebImageResolver({
        agentId,
        agentShareVisitor,
        serverDB,
        userId,
        workspaceId,
      }),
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
