import { vi } from 'vitest';

export const mockUi = async (importOriginal: <T>() => Promise<T>) => {
  const actual = await importOriginal<{ toast: Record<string, unknown> }>();
  return { ...actual, toast: { ...actual.toast, error: vi.fn() } };
};

export const mockScopedSwr = async () => {
  const actual = await vi.importActual('@/libs/swr');
  return {
    ...actual,
    mutate: vi.fn(),
  };
};

export const mockSwr = async () => {
  const actual = await vi.importActual<object>('swr');
  return {
    ...actual,
    mutate: vi.fn(),
  };
};

export const mockTopics = () => ({
  topicService: {
    recoverStaleRun: vi.fn(),
    removeTopics: vi.fn(),
    removeTopicsByAgentId: vi.fn(),
    removeTopicsByGroupId: vi.fn(),
    removeAllTopic: vi.fn(),
    removeTopic: vi.fn(),
    cloneTopic: vi.fn(),
    createTopic: vi.fn(),
    forkTopic: vi.fn(),
    updateTopicFavorite: vi.fn(),
    updateTopicMetadata: vi.fn(),
    updateTopicModel: vi.fn(),
    updateTopicTitle: vi.fn(),
    updateTopic: vi.fn(),
    batchRemoveTopics: vi.fn(),
    getTopicDetail: vi.fn(),
    getTopics: vi.fn(),
    queryTopics: vi.fn(),
    searchTopics: vi.fn(),
  },
});

export const mockMessages = () => ({
  messageService: {
    removeMessages: vi.fn(),
    removeMessagesByAssistant: vi.fn(),
    getMessages: vi.fn(),
  },
});

export const mockI18n = () => ({
  t: vi.fn((key, params) => (params.title ? key + '_' + params.title : key)),
});
