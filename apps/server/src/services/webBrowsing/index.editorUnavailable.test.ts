import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HeadlessEditorUnavailableError } from '@/server/services/headlessEditorWorker';

import { WebBrowsingDocumentService } from './index';

const mocks = vi.hoisted(() => ({
  createAgentMarkdownSnapshot: vi.fn(),
  documentModel: {
    create: vi.fn(),
    findBySource: vi.fn(),
  },
  documentService: {
    updateDocument: vi.fn(),
  },
  topicDocumentModel: {
    associate: vi.fn(),
  },
}));

vi.mock('@/database/models/document', () => ({
  DocumentModel: vi.fn(function () {
    return mocks.documentModel;
  }),
}));

vi.mock('@/database/models/topicDocument', () => ({
  TopicDocumentModel: vi.fn(function () {
    return mocks.topicDocumentModel;
  }),
}));

vi.mock('@/server/services/document', () => ({
  DocumentService: vi.fn(function () {
    return mocks.documentService;
  }),
}));

vi.mock('@/server/services/agentDocuments/headlessEditor', () => ({
  createAgentMarkdownSnapshot: mocks.createAgentMarkdownSnapshot,
}));

const timedOut = () =>
  new HeadlessEditorUnavailableError('timeout', 'Headless editor conversion exceeded 30000ms');

describe('WebBrowsingDocumentService.upsertCrawledDocument when the editor is unavailable', () => {
  let service: WebBrowsingDocumentService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.createAgentMarkdownSnapshot.mockRejectedValue(timedOut());
    mocks.topicDocumentModel.associate.mockResolvedValue({ documentId: 'doc', topicId: 'topic' });
    service = new WebBrowsingDocumentService({} as never, 'user-1');
  });

  it('saves a new page as Markdown alone, without editor data', async () => {
    mocks.documentModel.findBySource.mockResolvedValueOnce(undefined);
    mocks.documentModel.create.mockResolvedValueOnce({ id: 'doc-1' });

    const result = await service.upsertCrawledDocument({
      content: '# Big page\n\nbody',
      title: 'Big page',
      topicId: 'topic-1',
      url: 'https://example.com/big',
    });

    expect(result).toEqual({ id: 'doc-1', status: 'created' });
    expect(mocks.documentModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '# Big page\n\nbody',
        source: 'https://example.com/big',
        totalCharCount: '# Big page\n\nbody'.length,
        totalLineCount: 3,
      }),
    );
    expect(mocks.documentModel.create.mock.calls[0][0].editorData).toBeUndefined();
    expect(mocks.topicDocumentModel.associate).toHaveBeenCalledWith({
      documentId: 'doc-1',
      topicId: 'topic-1',
    });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"reason":"timeout"'));
  });

  it('keeps the previous version of a saved page instead of refreshing its Markdown alone', async () => {
    mocks.documentModel.findBySource.mockResolvedValueOnce({ content: 'old', id: 'doc-old' });

    await expect(
      service.upsertCrawledDocument({
        content: 'new body',
        title: 'Page',
        url: 'https://example.com/page',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });

    expect(mocks.documentService.updateDocument).not.toHaveBeenCalled();
    expect(mocks.documentModel.create).not.toHaveBeenCalled();
  });

  it('does not save a new page that opens with markup, which the empty-result guard exists for', async () => {
    mocks.documentModel.findBySource.mockResolvedValueOnce(undefined);

    await expect(
      service.upsertCrawledDocument({
        content: '  <html><body><div>only markup</div></body></html>',
        title: 'Raw page',
        url: 'https://example.com/raw',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });

    expect(mocks.documentModel.create).not.toHaveBeenCalled();
  });

  it('still refuses content the snapshot guard rejects', async () => {
    mocks.documentModel.findBySource.mockResolvedValueOnce(undefined);
    mocks.createAgentMarkdownSnapshot.mockRejectedValueOnce(
      new Error('Document content produced an empty document after Markdown parsing'),
    );

    await expect(
      service.upsertCrawledDocument({
        content: '<html></html>',
        title: 'Shell',
        url: 'https://example.com/shell',
      }),
    ).rejects.toThrow(/empty document/);

    expect(mocks.documentModel.create).not.toHaveBeenCalled();
  });
});
