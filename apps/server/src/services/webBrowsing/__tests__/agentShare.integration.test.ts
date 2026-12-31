import { agents, documentHistories, topics, users } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { SearchService } from '@/server/services/search';
import { agentDocumentsRuntime } from '@/server/services/toolExecution/serverRuntimes/agentDocuments';
import { webBrowsingRuntime } from '@/server/services/toolExecution/serverRuntimes/webBrowsing';

const serverDB = await getTestDB();
const agentId = 'web-share-agent';
const userId = 'web-share-owner';
const url = 'https://example.com/report';
const owner = { agentId, serverDB, toolManifestMap: {}, topicId: 'owner-topic', userId };

const visitor = (visitorUserId: string) => ({
  ...owner,
  agentShareVisitor: {
    agentId,
    shareId: 'share',
    toolGrants: [
      { identifier: webBrowsingRuntime.identifier },
      { apis: ['listDocuments', 'readDocument'], identifier: agentDocumentsRuntime.identifier },
    ],
    visitorUserId,
  },
  topicId: `topic-${visitorUserId}`,
});

describe('shared-agent web browsing', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await serverDB.delete(users).where(eq(users.id, userId));
  });

  it('isolates same-URL crawls, repeat saves and document reads by visitor topic', async () => {
    const first = visitor('alice');
    const second = visitor('bob');
    await serverDB.insert(users).values({ id: userId });
    await serverDB.insert(agents).values({ id: agentId, userId });
    await serverDB.insert(topics).values([
      { agentId, id: owner.topicId, userId },
      ...[first, second].map(({ agentShareVisitor, topicId }) => ({
        agentId,
        id: topicId,
        senderId: agentShareVisitor.visitorUserId,
        trigger: 'share',
        userId,
      })),
    ]);

    const crawlPages = vi.spyOn(SearchService.prototype, 'crawlPages');
    const crawl = async (context: typeof owner, content: string) => {
      crawlPages.mockResolvedValueOnce({
        results: [
          {
            crawler: 'naive',
            data: { content, contentType: 'text', title: 'Report', url },
            originalUrl: url,
          },
        ],
      });
      const runtime = await webBrowsingRuntime.factory(context);
      await runtime.crawlSinglePage({ url });
    };

    // Use the editor's canonical Markdown (including the final newline) for a byte-identical repeat.
    const aliceBody = 'Alice copy\n';
    await crawl(owner, 'Owner copy\n');
    await crawl(first, aliceBody);
    await crawl(second, 'Bob copy\n');

    const ownerDocs = new AgentDocumentsService(serverDB, userId);
    const [ownerDoc] = await ownerDocs.listDocumentsForTopic(agentId, owner.topicId, 'web');
    const firstDocs = agentDocumentsRuntime.factory(first);
    const secondDocs = agentDocumentsRuntime.factory(second);
    const list = { scope: 'currentTopic', sourceType: 'web' };
    const firstList = await firstDocs.listDocuments(list, first);
    const secondList = await secondDocs.listDocuments(list, second);
    expect(firstList.state.documents).toHaveLength(1);
    expect(secondList.state.documents).toHaveLength(1);
    const [alice] = firstList.state.documents;
    const [bob] = secondList.state.documents;
    expect(new Set([ownerDoc.documentId, alice.documentId, bob.documentId]).size).toBe(3);

    await crawl(first, aliceBody);
    await crawl(first, 'Alice revised\n');
    expect((await firstDocs.listDocuments(list, first)).state.documents).toMatchObject([
      { documentId: alice.documentId, id: alice.id },
    ]);
    const revisions = await serverDB
      .select({ documentId: documentHistories.documentId })
      .from(documentHistories)
      .where(eq(documentHistories.userId, userId));
    expect(revisions).toEqual([{ documentId: alice.documentId }]);

    await expect(
      firstDocs.readDocument({ format: 'markdown', id: alice.id }, first),
    ).resolves.toMatchObject({
      content: 'Alice revised\n',
      success: true,
    });
    await expect(
      secondDocs.readDocument({ format: 'markdown', id: bob.id }, second),
    ).resolves.toMatchObject({
      content: 'Bob copy\n',
      success: true,
    });
    await expect(firstDocs.readDocument({ id: ownerDoc.id }, first)).resolves.toMatchObject({
      success: false,
    });
    await expect(secondDocs.readDocument({ id: alice.documentId }, second)).resolves.toMatchObject({
      success: false,
    });
    await expect(ownerDocs.getDocumentById(alice.id, agentId)).resolves.toBeUndefined();
    await expect(ownerDocs.getDocumentById(ownerDoc.id, agentId)).resolves.toMatchObject({
      content: 'Owner copy\n',
    });
    await expect(ownerDocs.listDocuments(agentId, 'web')).resolves.toMatchObject([
      { id: ownerDoc.id },
    ]);
  });
});
