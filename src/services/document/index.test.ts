import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentService as DocumentServiceType } from './index';

const mockDeleteDocument = vi.fn();
const mockDeleteDocuments = vi.fn();
const mockMutate = vi.fn();
const mockNotifyStorageUsageChanged = vi.fn();

describe('DocumentService.updateDocument', () => {
  let DocumentService: typeof DocumentServiceType;
  let service: DocumentServiceType;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('@/business/client/onStorageUsageChanged', () => ({
      notifyStorageUsageChanged: mockNotifyStorageUsageChanged,
    }));
    vi.doMock('@/libs/trpc/client', () => ({
      lambdaClient: {
        document: {
          deleteDocument: {
            mutate: mockDeleteDocument,
          },
          deleteDocuments: {
            mutate: mockDeleteDocuments,
          },
          updateDocument: {
            mutate: mockMutate,
          },
        },
      },
    }));
    vi.doMock('@/services/work', () => ({
      workService: {
        refreshAllConversations: vi.fn().mockResolvedValue(undefined),
        refreshWorkspaceLists: vi.fn().mockResolvedValue(undefined),
      },
    }));
    ({ DocumentService } = await import('./index'));
    service = new DocumentService();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('sends breakAutosaveWindow: true on first autosave for a doc id', async () => {
    mockMutate.mockResolvedValue({ historyAppended: true, id: 'doc-1', savedAt: undefined });

    await service.updateDocument({ editorData: 'data', id: 'doc-1', saveSource: 'autosave' });

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ breakAutosaveWindow: true, id: 'doc-1' }),
    );
  });

  it('does not send breakAutosaveWindow on second autosave for same doc id', async () => {
    mockMutate.mockResolvedValue({ historyAppended: true, id: 'doc-1', savedAt: undefined });

    await service.updateDocument({ editorData: 'data1', id: 'doc-1', saveSource: 'autosave' });
    await service.updateDocument({ editorData: 'data2', id: 'doc-1', saveSource: 'autosave' });

    expect(mockMutate).toHaveBeenNthCalledWith(
      2,
      expect.not.objectContaining({ breakAutosaveWindow: true }),
    );
  });

  it('retries breakAutosaveWindow on next autosave when first mutation fails', async () => {
    mockMutate
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValue({ historyAppended: true, id: 'doc-2', savedAt: undefined });

    await expect(
      service.updateDocument({ editorData: 'data', id: 'doc-2', saveSource: 'autosave' }),
    ).rejects.toThrow('network error');

    await service.updateDocument({ editorData: 'data', id: 'doc-2', saveSource: 'autosave' });

    expect(mockMutate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ breakAutosaveWindow: true, id: 'doc-2' }),
    );
  });

  it('never sends breakAutosaveWindow for non-autosave saves', async () => {
    mockMutate.mockResolvedValue({ historyAppended: true, id: 'doc-3', savedAt: undefined });

    await service.updateDocument({ editorData: 'data', id: 'doc-3', saveSource: 'manual' });

    expect(mockMutate).toHaveBeenCalledWith(
      expect.not.objectContaining({ breakAutosaveWindow: true }),
    );
  });

  it('non-autosave save does not consume the one-shot for the same doc id', async () => {
    mockMutate.mockResolvedValue({ historyAppended: true, id: 'doc-4', savedAt: undefined });

    await service.updateDocument({ editorData: 'data', id: 'doc-4', saveSource: 'manual' });
    await service.updateDocument({ editorData: 'data', id: 'doc-4', saveSource: 'autosave' });

    expect(mockMutate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ breakAutosaveWindow: true, id: 'doc-4' }),
    );
  });

  it('serializes updatedAt to an ISO string, matching savedAt serialization', async () => {
    const updatedAt = new Date('2026-04-11T00:00:05.000Z');
    mockMutate.mockResolvedValue({ historyAppended: false, id: 'doc-5', updatedAt });

    const result = await service.updateDocument({ id: 'doc-5', title: 'New Title' });

    expect(result.updatedAt).toBe(updatedAt.toISOString());
  });

  it('notifies storage usage listeners after deleting a document or batch of documents', async () => {
    mockDeleteDocument.mockResolvedValue(undefined);
    mockDeleteDocuments.mockResolvedValue(undefined);

    await service.deleteDocument('docs_1');
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);

    await service.deleteDocuments([]);
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);

    await service.deleteDocuments(['docs_2', 'docs_3']);
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(2);
  });
});
