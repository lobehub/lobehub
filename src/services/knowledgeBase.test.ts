import { beforeEach, describe, expect, it, vi } from 'vitest';

import { knowledgeBaseService } from './knowledgeBase';

const { mockNotifyStorageUsageChanged, mockRemoveKnowledgeBase } = vi.hoisted(() => ({
  mockNotifyStorageUsageChanged: vi.fn(),
  mockRemoveKnowledgeBase: vi.fn(),
}));

vi.mock('@/business/client/onStorageUsageChanged', () => ({
  notifyStorageUsageChanged: mockNotifyStorageUsageChanged,
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    knowledgeBase: {
      removeKnowledgeBase: { mutate: mockRemoveKnowledgeBase },
    },
  },
}));

describe('KnowledgeBaseService.deleteKnowledgeBase', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('notifies storage usage listeners after deleting a knowledge base', async () => {
    mockRemoveKnowledgeBase.mockResolvedValue({ success: true });

    await knowledgeBaseService.deleteKnowledgeBase('kb_1');

    expect(mockRemoveKnowledgeBase).toHaveBeenCalledWith({ id: 'kb_1' });
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);
  });
});
