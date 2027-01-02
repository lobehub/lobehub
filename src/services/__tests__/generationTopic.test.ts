import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lambdaClient } from '@/libs/trpc/client';

import { ServerService } from '../generationTopic';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    generationTopic: {
      getAllGenerationTopics: { query: vi.fn() },
      createTopic: { mutate: vi.fn() },
      updateTopic: { mutate: vi.fn() },
      updateTopicCover: { mutate: vi.fn() },
      deleteTopic: { mutate: vi.fn() },
    },
  },
}));

describe('GenerationTopic ServerService', () => {
  let service: ServerService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ServerService();
  });

  it('createTopic should call lambdaClient with undefined', async () => {
    await service.createTopic();
    expect(lambdaClient.generationTopic.createTopic.mutate).toBeCalledWith(undefined);
  });

  it('createTopic should pass type, visibility, and title to lambdaClient', async () => {
    await service.createTopic('image', 'public', 'A mountain lake at sunrise');
    expect(lambdaClient.generationTopic.createTopic.mutate).toBeCalledWith({
      title: 'A mountain lake at sunrise',
      type: 'image',
      visibility: 'public',
    });
  });
});
