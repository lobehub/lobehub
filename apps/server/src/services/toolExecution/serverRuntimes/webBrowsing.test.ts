import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { SearchService } from '@/server/services/search';
import * as userChannelsModule from '@/server/services/search/userChannels';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';
import * as webBrowsingServiceModule from '@/server/services/webBrowsing';

import { webBrowsingRuntime } from './webBrowsing';

const { isShareBlockedBuiltinDispatch } = vi.hoisted(() => ({
  isShareBlockedBuiltinDispatch: vi.fn(),
}));
vi.mock('@/business/server/agent-share/gate', () => ({ isShareBlockedBuiltinDispatch }));

describe('webBrowsingRuntime', () => {
  const url = 'https://example.com/report';
  const longPage = Array.from({ length: 1500 }, (_, i) => `line ${i + 1}: ${'x'.repeat(25)}`).join(
    '\n',
  );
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

  it.each([
    { granted: false, offered: true },
    { granted: true, offered: false },
    { granted: true, offered: true },
  ])(
    'only suggests paging when crawlSinglePage is both offered ($offered) and granted ($granted)',
    async ({ granted, offered }) => {
      mockCrawl(longPage);
      isShareBlockedBuiltinDispatch.mockReturnValue(!granted);
      const { api, identifier } = WebBrowsingManifest;
      const runtime = await webBrowsingRuntime.factory({
        ...context,
        agentShareVisitor: {
          agentId: context.agentId,
          shareId: 'share',
          visitorUserId: 'visitor',
        },
        toolManifestMap: {
          [identifier]: {
            ...WebBrowsingManifest,
            api: offered ? api : api.filter(({ name }) => name === 'crawlMultiPages'),
          },
        },
      });

      const result = await runtime.crawlMultiPages({ urls: [url] });

      expect(result.success).toBe(true);
      expect(result.content.includes('call crawlSinglePage')).toBe(granted && offered);
    },
  );

  it('skips document persistence when running outside a topic', async () => {
    const { associateDocument, upsertCrawledDocument } = mockCrawl();
    const runtime = await webBrowsingRuntime.factory(context);
    const result = await runtime.crawlSinglePage({ url });

    expect(result.success).toBe(true);
    expect(upsertCrawledDocument).not.toHaveBeenCalled();
    expect(associateDocument).not.toHaveBeenCalled();
  });
});
