import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { SearchService } from '@/server/services/search';
import * as userChannelsModule from '@/server/services/search/userChannels';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';
import * as webBrowsingServiceModule from '@/server/services/webBrowsing';

import { webBrowsingRuntime } from './webBrowsing';

describe('webBrowsingRuntime', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('binds crawled pages exclusively to the current topic and keeps the offset continuation intact past 25k chars', async () => {
    const longPage = Array.from(
      { length: 1500 },
      (_, i) => `line ${i + 1}: ${'x'.repeat(25)}`,
    ).join('\n');
    const upsertCrawledDocument = vi
      .fn()
      .mockResolvedValue({ id: 'docs_1', status: 'created' as const });

    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'crawlPages').mockResolvedValue({
      results: [
        {
          crawler: 'naive',
          data: {
            content: longPage,
            contentType: 'text',
            title: 'WSOP Results',
            url: 'https://www.wsop.com/tournaments/result/18579/',
          },
          originalUrl: 'https://www.wsop.com/tournaments/result/18579/',
        },
      ],
    });
    vi.spyOn(webBrowsingServiceModule, 'WebBrowsingDocumentService').mockImplementation(
      function () {
        return { upsertCrawledDocument } as any;
      },
    );
    const associateAgentDocSpy = vi.spyOn(AgentDocumentsService.prototype, 'associateDocument');

    const runtime = await webBrowsingRuntime.factory({
      agentId: 'agt_1',
      agentVisibility: 'private',
      serverDB: {} as any,
      toolManifestMap: {},
      topicId: 'tpc_1',
      userId: 'user_1',
    });

    const result = await runtime.crawlSinglePage({
      url: 'https://www.wsop.com/tournaments/result/18579/',
    });

    expect(upsertCrawledDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        topicId: 'tpc_1',
        url: 'https://www.wsop.com/tournaments/result/18579/',
      }),
    );
    expect(associateAgentDocSpy).not.toHaveBeenCalled();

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
    expect(archived.content).toContain(
      'call crawlSinglePage with url="https://www.wsop.com/tournaments/result/18579/" and offset=',
    );
    expect(archived.content).toContain('</page>\n</crawlResults>');
  });

  it('skips document persistence when running outside a topic', async () => {
    const upsertCrawledDocument = vi.fn();
    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'crawlPages').mockResolvedValue({
      results: [
        {
          crawler: 'naive',
          data: {
            content: 'short body',
            contentType: 'text',
            title: 'Short',
            url: 'https://a.example',
          },
          originalUrl: 'https://a.example',
        },
      ],
    });
    vi.spyOn(webBrowsingServiceModule, 'WebBrowsingDocumentService').mockImplementation(
      function () {
        return { upsertCrawledDocument } as any;
      },
    );

    const runtime = await webBrowsingRuntime.factory({
      agentId: 'agt_1',
      serverDB: {} as any,
      toolManifestMap: {},
      userId: 'user_1',
    });
    const result = await runtime.crawlSinglePage({ url: 'https://a.example' });

    expect(result.success).toBe(true);
    expect(upsertCrawledDocument).not.toHaveBeenCalled();
  });
});
