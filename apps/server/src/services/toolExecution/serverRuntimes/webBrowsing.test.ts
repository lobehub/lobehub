import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { SearchService } from '@/server/services/search';
import * as userChannelsModule from '@/server/services/search/userChannels';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';
import * as webBrowsingServiceModule from '@/server/services/webBrowsing';

import { webBrowsingRuntime } from './webBrowsing';

describe('webBrowsingRuntime', () => {
  const url = 'https://example.com/report';
  const context = {
    agentId: 'agt_1',
    serverDB: {} as never,
    toolManifestMap: {},
    userId: 'user_1',
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const mockCrawl = (content = 'short body') => {
    const upsertCrawledDocument = vi
      .fn()
      .mockResolvedValue({ id: 'docs_1', status: 'created' as const });

    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'crawlPages').mockResolvedValue({
      results: [
        {
          crawler: 'naive',
          data: { content, contentType: 'text', title: 'Monthly report', url },
          originalUrl: url,
        },
      ],
    });
    vi.spyOn(webBrowsingServiceModule, 'WebBrowsingDocumentService').mockImplementation(
      function () {
        return {
          upsertCrawledDocument,
        } as unknown as webBrowsingServiceModule.WebBrowsingDocumentService;
      },
    );
    const associateDocument = vi
      .spyOn(AgentDocumentsService.prototype, 'associateDocument')
      .mockResolvedValue({ id: 'binding' });
    return { associateDocument, upsertCrawledDocument };
  };

  it('binds a page to both its topic and agent without requiring the document tool for paging', async () => {
    const longPage = Array.from(
      { length: 1500 },
      (_, i) => `line ${i + 1}: ${'x'.repeat(25)}`,
    ).join('\n');
    const { associateDocument, upsertCrawledDocument } = mockCrawl(longPage);
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      agentVisibility: 'private',
      topicId: 'tpc_1',
    });

    const result = await runtime.crawlSinglePage({ url });
    await runtime.crawlSinglePage({ offset: 2, url });

    expect(upsertCrawledDocument).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topicId: 'tpc_1', url }),
    );
    expect(associateDocument).toHaveBeenCalledExactlyOnceWith('agt_1', 'docs_1');

    // Outer tool-result archiver must not chop off the XML tail + offset continuation notice.
    const archived = await archiveToolResultIfNeeded({
      agentId: 'agt_1',
      apiName: 'crawlSinglePage',
      canReadArchive: false,
      content: result.content,
      identifier: webBrowsingRuntime.identifier,
      toolCallId: 'call_1',
      topicId: 'tpc_1',
      userId: 'user_1',
    });
    expect(archived.content).toBe(result.content);
    expect(archived.content).toContain(`call crawlSinglePage with url="${url}" and offset=`);
    expect(archived.content).toContain('</page>\n</crawlResults>');
  });

  it('does not promote a share visitor’s crawl into the owner’s agent history', async () => {
    const { associateDocument, upsertCrawledDocument } = mockCrawl();
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      agentShareVisitor: { agentId: 'agt_1', shareId: 'share', visitorUserId: 'visitor' },
      topicId: 'tpc_1',
    });
    await runtime.crawlSinglePage({ url });
    expect(upsertCrawledDocument).toHaveBeenCalledWith(
      expect.objectContaining({ topicId: 'tpc_1' }),
    );
    expect(associateDocument).not.toHaveBeenCalled();
  });

  it('skips document persistence when running outside a topic', async () => {
    const { associateDocument, upsertCrawledDocument } = mockCrawl();
    const runtime = await webBrowsingRuntime.factory(context);
    const result = await runtime.crawlSinglePage({ url });

    expect(result.success).toBe(true);
    expect(upsertCrawledDocument).not.toHaveBeenCalled();
    expect(associateDocument).not.toHaveBeenCalled();
  });
});
