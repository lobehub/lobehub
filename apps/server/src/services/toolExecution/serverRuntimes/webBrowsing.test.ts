import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { createMediaFileRef } from '@lobechat/const/mediaRef';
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

const runtimeMocks = vi.hoisted(() => ({
  fileFindById: vi.fn(),
  getFileAccessUrl: vi.fn(),
  messageQuery: vi.fn(),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { findById: runtimeMocks.fileFindById };
  }),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return { query: runtimeMocks.messageQuery };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFileAccessUrl: runtimeMocks.getFileAccessUrl };
  }),
}));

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
    runtimeMocks.fileFindById.mockReset();
    runtimeMocks.getFileAccessUrl.mockReset();
    runtimeMocks.messageQuery.mockReset();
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

  it('resolves image.ref through the topic messages and file service', async () => {
    const ref = createMediaFileRef({ index: 0, messageId: 'msg_current', type: 'image' });
    runtimeMocks.messageQuery.mockResolvedValue([
      {
        id: 'msg_current',
        imageList: [{ id: 'file_1', url: 'storage-key' }],
        role: 'user',
      },
    ]);
    runtimeMocks.fileFindById.mockResolvedValue({
      id: 'file_1',
      url: 'storage-key',
    });
    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'webSearch').mockResolvedValue({
      costTime: 1,
      query: '',
      resultNumbers: 0,
      results: [],
    });
    vi.spyOn(webBrowsingServiceModule, 'WebBrowsingDocumentService');
    runtimeMocks.getFileAccessUrl.mockResolvedValue('https://files.example.com/f/file_1');
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      messageId: 'msg_current',
      threadId: 'thd_1',
      topicId: 'tpc_1',
    });

    const result = await runtime.search({ image: { ref }, query: '' });

    expect(runtimeMocks.messageQuery).toHaveBeenCalledWith({
      threadId: 'thd_1',
      topicId: 'tpc_1',
    });
    expect(runtimeMocks.fileFindById).toHaveBeenCalledWith(
      'file_1',
      expect.objectContaining({ accessScope: expect.any(Object) }),
    );
    expect(runtimeMocks.getFileAccessUrl).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'file_1', url: 'storage-key' }),
    );
    expect(SearchService.prototype.webSearch).toHaveBeenCalledWith(
      {
        image: { url: 'https://files.example.com/f/file_1' },
        query: '',
      },
      undefined,
    );
    expect(result.content).toContain('No matching images found');
  });

  it('resolves image.ref through group messages when only groupId is present', async () => {
    const ref = createMediaFileRef({ index: 0, messageId: 'msg_current', type: 'image' });
    runtimeMocks.messageQuery.mockResolvedValue([
      {
        id: 'msg_current',
        imageList: [{ id: 'file_1', url: 'storage-key' }],
        role: 'user',
      },
    ]);
    runtimeMocks.fileFindById.mockResolvedValue({
      id: 'file_1',
      url: 'storage-key',
    });
    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'webSearch').mockResolvedValue({
      costTime: 1,
      query: '',
      resultNumbers: 0,
      results: [],
    });
    runtimeMocks.getFileAccessUrl.mockResolvedValue('https://files.example.com/f/file_1');
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      groupId: 'grp_1',
      messageId: 'msg_current',
    });

    const result = await runtime.search({ image: { ref }, query: '' });

    expect(runtimeMocks.messageQuery).toHaveBeenCalledWith({ groupId: 'grp_1' });
    expect(runtimeMocks.fileFindById).toHaveBeenCalledWith(
      'file_1',
      expect.objectContaining({ accessScope: expect.any(Object) }),
    );
    expect(SearchService.prototype.webSearch).toHaveBeenCalledWith(
      {
        image: { url: 'https://files.example.com/f/file_1' },
        query: '',
      },
      undefined,
    );
    expect(result.success).toBe(true);
  });

  it('converts a data URI file access URL into raw base64', async () => {
    const ref = createMediaFileRef({ index: 0, messageId: 'msg_current', type: 'image' });
    runtimeMocks.messageQuery.mockResolvedValue([
      {
        id: 'msg_current',
        imageList: [{ id: 'file_1', url: 'storage-key' }],
        role: 'user',
      },
    ]);
    runtimeMocks.fileFindById.mockResolvedValue({ id: 'file_1', url: 'storage-key' });
    runtimeMocks.getFileAccessUrl.mockResolvedValue('data:image/png;base64,QUJD');
    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'webSearch').mockResolvedValue({
      costTime: 1,
      query: '',
      resultNumbers: 0,
      results: [],
    });
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      messageId: 'msg_current',
      topicId: 'tpc_1',
    });

    await runtime.search({ image: { ref }, query: '' });

    expect(SearchService.prototype.webSearch).toHaveBeenCalledWith(
      { image: { base64: 'QUJD' }, query: '' },
      undefined,
    );
  });

  it('resolves an image_N shorthand against the user message before the tool-call trigger', async () => {
    runtimeMocks.messageQuery.mockResolvedValue([
      {
        id: 'msg_user',
        imageList: [{ id: 'file_1', url: 'https://files.example.com/f/file_1' }],
        role: 'user',
      },
      { id: 'msg_assistant', role: 'assistant' },
    ]);
    runtimeMocks.fileFindById.mockResolvedValue({
      id: 'file_1',
      url: 'https://files.example.com/f/file_1',
    });
    runtimeMocks.getFileAccessUrl.mockResolvedValue('https://files.example.com/f/file_1');
    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    vi.spyOn(SearchService.prototype, 'webSearch').mockResolvedValue({
      costTime: 1,
      query: '',
      resultNumbers: 0,
      results: [],
    });
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      messageId: 'msg_assistant',
      topicId: 'tpc_1',
    });

    const result = await runtime.search({ image: { ref: 'image_1' }, query: '' });

    expect(result.success).toBe(true);
    expect(SearchService.prototype.webSearch).toHaveBeenCalledWith(
      { image: { url: 'https://files.example.com/f/file_1' }, query: '' },
      undefined,
    );
  });

  it('rejects internal image.ref resolution for share visitors', async () => {
    vi.spyOn(userChannelsModule, 'getUserChannelPreferences').mockResolvedValue(undefined);
    const webSearch = vi.spyOn(SearchService.prototype, 'webSearch');
    const runtime = await webBrowsingRuntime.factory({
      ...context,
      agentShareVisitor: {
        agentId: context.agentId,
        shareId: 'share',
        toolGrants: [],
        visitorUserId: 'visitor',
      },
    });

    const result = await runtime.search({ image: { ref: 'image_1' }, query: '' });

    expect(result.success).toBe(false);
    expect(result.content).toContain('unavailable to share visitors');
    expect(runtimeMocks.messageQuery).not.toHaveBeenCalled();
    expect(webSearch).not.toHaveBeenCalled();
  });
});
