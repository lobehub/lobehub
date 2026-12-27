import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatService } from '@/services/aiChat';
import { generationService } from '@/services/generation';
import { generationTopicService } from '@/services/generationTopic';
import { imageService } from '@/services/image';
import { getAiInfraStoreState } from '@/store/aiInfra';
import { AsyncTaskStatus } from '@/types/asyncTask';

import { useAgentStore } from '../../store';

vi.mock('@/services/aiChat', () => ({ aiChatService: { generateJSON: vi.fn() } }));

vi.mock('@/services/generation', () => ({
  generationService: { deleteGeneration: vi.fn(), getGenerationStatus: vi.fn() },
}));

vi.mock('@/services/generationTopic', () => ({
  generationTopicService: { createTopic: vi.fn() },
}));

vi.mock('@/services/image', () => ({
  imageService: { createImage: vi.fn() },
}));

vi.mock('@/store/aiInfra', () => ({
  getAiInfraStoreState: vi.fn(),
}));

const input = {
  avatarIdentity: '🦄',
  backgroundIdentity: '#fff',
  description: 'Writes and reviews TypeScript',
  id: 'agent-a',
  kind: 'avatar' as const,
  name: 'Coco',
};

beforeEach(() => {
  vi.clearAllMocks();
  useAgentStore.setState({ agentArtworkGenerationMap: {} });
  vi.mocked(getAiInfraStoreState).mockReturnValue({
    enabledImageModelList: [
      {
        children: [{ abilities: {}, id: 'gpt-image-2' }],
        id: 'openai',
        name: 'OpenAI',
        source: 'builtin',
      },
    ],
  } as ReturnType<typeof getAiInfraStoreState>);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AgentArtworkAction', () => {
  it('keeps a per-agent generating state until the image is saved', async () => {
    let startGeneration: (value: string) => void = () => {};
    vi.mocked(generationTopicService.createTopic).mockReturnValue(
      new Promise((resolve) => {
        startGeneration = resolve;
      }),
    );
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/avatar.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    const updateAgentMetaById = vi.fn().mockResolvedValue(undefined);
    useAgentStore.setState({ updateAgentMetaById });

    const promise = useAgentStore.getState().generateAgentArtwork(input);

    expect(useAgentStore.getState().agentArtworkGenerationMap?.['agent-a']).toEqual({
      kind: 'avatar',
      status: 'generating',
    });

    startGeneration('topic-1');
    await promise;

    expect(updateAgentMetaById).toHaveBeenCalledWith('agent-a', {
      avatar: 'https://example.com/avatar.webp',
    });
    expect(useAgentStore.getState().agentArtworkGenerationMap?.['agent-a']).toBeUndefined();
  });

  it('saves the finalized avatar but resolves with the generated original', async () => {
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/avatar.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    const updateAgentMetaById = vi.fn().mockResolvedValue(undefined);
    useAgentStore.setState({ updateAgentMetaById });
    const finalize = vi.fn().mockResolvedValue('https://example.com/avatar-cut-out.png');

    const url = await useAgentStore.getState().generateAgentArtwork({ ...input, finalize });

    expect(finalize).toHaveBeenCalledWith('https://example.com/avatar.webp');
    expect(updateAgentMetaById).toHaveBeenCalledWith('agent-a', {
      avatar: 'https://example.com/avatar-cut-out.png',
    });
    expect(url).toBe('https://example.com/avatar.webp');
  });

  it('does not save an avatar whose generation was cancelled while finalizing', async () => {
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/avatar.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    const updateAgentMetaById = vi.fn().mockResolvedValue(undefined);
    useAgentStore.setState({ updateAgentMetaById });
    const finalize = vi.fn(async (url: string) => {
      await useAgentStore.getState().cancelAgentArtworkGeneration('agent-a');
      return url;
    });

    const url = await useAgentStore.getState().generateAgentArtwork({ ...input, finalize });

    expect(url).toBeUndefined();
    expect(updateAgentMetaById).not.toHaveBeenCalled();
  });

  it('returns companion artwork without replacing persisted agent metadata', async () => {
    vi.mocked(getAiInfraStoreState).mockReturnValue({
      enabledImageModelList: [
        {
          children: [
            {
              abilities: {},
              id: 'gemini-3.1-flash-lite-image:image',
              parameters: {
                aspectRatio: { default: 'auto', enum: ['auto', '1:1', '3:4'] },
                prompt: { default: '' },
              },
            },
          ],
          id: 'google',
          name: 'Google',
          source: 'builtin',
        },
      ],
    } as unknown as ReturnType<typeof getAiInfraStoreState>);
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/full-body.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    const updateAgentMetaById = vi.fn().mockResolvedValue(undefined);
    useAgentStore.setState({ updateAgentMetaById });

    const url = await useAgentStore.getState().generateAgentArtwork({
      ...input,
      composition: 'fullBody',
      persist: false,
    });

    expect(url).toBe('https://example.com/full-body.webp');
    expect(imageService.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          aspectRatio: '3:4',
          prompt: expect.stringContaining('distinctive portrait character image'),
        }),
      }),
    );
    expect(imageService.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          prompt: expect.stringContaining('<avatar_identity>🦄</avatar_identity>'),
        }),
      }),
    );
    expect(updateAgentMetaById).not.toHaveBeenCalled();
  });

  it('passes the existing avatar as a reference image when generating a background', async () => {
    vi.mocked(getAiInfraStoreState).mockReturnValue({
      enabledImageModelList: [
        {
          children: [
            {
              abilities: {},
              id: 'gpt-image-2',
              parameters: { imageUrls: { default: [], maxCount: 1 }, prompt: { default: '' } },
            },
          ],
          id: 'openai',
          name: 'OpenAI',
          source: 'builtin',
        },
      ],
    } as unknown as ReturnType<typeof getAiInfraStoreState>);
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/background.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    useAgentStore.setState({ updateAgentMetaById: vi.fn().mockResolvedValue(undefined) });

    await useAgentStore.getState().generateAgentArtwork({
      ...input,
      kind: 'background',
      referenceImageUrl: 'https://example.com/avatar.webp',
    });

    expect(imageService.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          imageUrls: ['https://example.com/avatar.webp'],
          prompt: expect.stringContaining('attached existing avatar as the visual source of truth'),
        }),
      }),
    );
  });

  it('attaches every style reference when the model has no image input cap', async () => {
    vi.mocked(getAiInfraStoreState).mockReturnValue({
      enabledImageModelList: [
        {
          children: [
            {
              abilities: {},
              id: 'gemini-3.1-flash-lite-image:image',
              parameters: {
                aspectRatio: { default: 'auto', enum: ['auto', '1:1', '16:9'] },
                imageUrls: { default: [] },
                prompt: { default: '' },
              },
            },
          ],
          id: 'google',
          name: 'Google',
          source: 'builtin',
        },
      ],
    } as unknown as ReturnType<typeof getAiInfraStoreState>);
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/avatar.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    useAgentStore.setState({ updateAgentMetaById: vi.fn().mockResolvedValue(undefined) });

    await useAgentStore.getState().generateAgentArtwork({
      ...input,
      referenceImageUrl: 'https://example.com/background.webp',
      styleReferenceImageUrls: ['https://example.com/ref-a.webp', 'https://example.com/ref-b.webp'],
    });

    expect(imageService.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          aspectRatio: '1:1',
          imageUrls: ['https://example.com/ref-a.webp', 'https://example.com/ref-b.webp'],
          prompt: expect.stringContaining('as the target character style'),
        }),
      }),
    );
    const { prompt } = vi.mocked(imageService.createImage).mock.calls[0][0].params;
    expect(prompt).not.toContain('attached existing profile background');
  });

  it('truncates style references to the model image input cap', async () => {
    vi.mocked(getAiInfraStoreState).mockReturnValue({
      enabledImageModelList: [
        {
          children: [
            {
              abilities: {},
              id: 'gpt-image-2',
              parameters: { imageUrls: { default: [], maxCount: 1 }, prompt: { default: '' } },
            },
          ],
          id: 'openai',
          name: 'OpenAI',
          source: 'builtin',
        },
      ],
    } as unknown as ReturnType<typeof getAiInfraStoreState>);
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/avatar.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    useAgentStore.setState({ updateAgentMetaById: vi.fn().mockResolvedValue(undefined) });

    await useAgentStore.getState().generateAgentArtwork({
      ...input,
      styleReferenceImageUrls: ['https://example.com/ref-a.webp', 'https://example.com/ref-b.webp'],
    });

    expect(imageService.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          imageUrls: ['https://example.com/ref-a.webp'],
          prompt: expect.stringContaining('as the target character style'),
        }),
      }),
    );
  });

  it('keeps a retryable error state when generation cannot start', async () => {
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({ success: false } as never);

    await expect(useAgentStore.getState().generateAgentArtwork(input)).rejects.toThrow(
      'Image generation could not be started',
    );

    expect(useAgentStore.getState().agentArtworkGenerationMap?.['agent-a']).toEqual({
      error: 'Image generation could not be started',
      kind: 'avatar',
      status: 'error',
    });
  });

  it('cancels polling, deletes the generation, and clears the loading state', async () => {
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      status: AsyncTaskStatus.Processing,
    } as never);
    const updateAgentMetaById = vi.fn().mockResolvedValue(undefined);
    useAgentStore.setState({ updateAgentMetaById });

    const promise = useAgentStore.getState().generateAgentArtwork(input);
    await vi.waitFor(() => expect(generationService.getGenerationStatus).toHaveBeenCalled());
    await useAgentStore.getState().cancelAgentArtworkGeneration('agent-a');
    await promise;

    expect(generationService.deleteGeneration).toHaveBeenCalledWith('generation-1');
    expect(updateAgentMetaById).not.toHaveBeenCalled();
    expect(useAgentStore.getState().agentArtworkGenerationMap?.['agent-a']).toBeUndefined();
  });

  it('deletes a generation that starts after cancellation was requested', async () => {
    let finishCreateImage: (value: unknown) => void = () => {};
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockReturnValue(
      new Promise((resolve) => {
        finishCreateImage = resolve;
      }) as never,
    );

    const promise = useAgentStore.getState().generateAgentArtwork(input);
    await vi.waitFor(() => expect(imageService.createImage).toHaveBeenCalled());
    await useAgentStore.getState().cancelAgentArtworkGeneration('agent-a');
    finishCreateImage({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    });
    await promise;

    expect(generationService.deleteGeneration).toHaveBeenCalledWith('generation-1');
    expect(generationService.getGenerationStatus).not.toHaveBeenCalled();
    expect(useAgentStore.getState().agentArtworkGenerationMap?.['agent-a']).toBeUndefined();
  });
});

describe('generateAgentCharacterCard', () => {
  const written = {
    catchphrase: 'Let me find a counterexample.',
    gender: 'unknown',
    mbti: 'ENTP',
    notes: [{ description: 'Full of labels.', title: 'Notebook' }],
    traits: ['Contrarian'],
    zodiac: 'gemini',
  };
  const request = {
    id: 'agent-a',
    locale: 'en-US',
    referenceImageUrl: 'https://example.com/avatar.png',
    style: 'anime' as const,
  };
  const sentPrompt = () => {
    const [params] = vi.mocked(imageService.createImage).mock.calls[0];
    return (params.params as { prompt: string }).prompt;
  };

  beforeEach(() => {
    vi.mocked(aiChatService.generateJSON).mockResolvedValue({
      data: written,
      tracingId: 'trace-1',
    });
    vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
    vi.mocked(imageService.createImage).mockResolvedValue({
      data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
      success: true,
    } as never);
    vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
      generation: { asset: { url: 'https://example.com/sheet.webp' } },
      status: AsyncTaskStatus.Success,
    } as never);
    useAgentStore.setState({
      agentMap: { 'agent-a': { name: 'Coco', profile: { mbti: 'INTJ' } } },
      updateAgentMetaById: vi.fn(async (id: string, meta: object) => {
        useAgentStore.setState((s) => ({
          agentMap: { ...s.agentMap, [id]: { ...s.agentMap[id], ...meta } },
        }));
      }),
    });
  });

  it('writes the missing text, draws the sheet from it and keeps what was there', async () => {
    await useAgentStore.getState().generateAgentCharacterCard(request);

    expect(sentPrompt()).toContain('Notebook: Full of labels.');
    expect(useAgentStore.getState().agentMap['agent-a']?.profile).toEqual({
      catchphrase: written.catchphrase,
      characterNotes: written.notes,
      characterSheet: 'https://example.com/sheet.webp',
      mbti: 'INTJ',
      personaTraits: written.traits,
      zodiac: 'gemini',
    });
    expect(useAgentStore.getState().agentArtworkGenerationMap).toEqual({});
  });

  it('writes the text from how the agent talks', async () => {
    useAgentStore.setState({
      agentMap: { 'agent-a': { chatConfig: { speakingStyle: '诶 你先别信' }, name: 'Coco' } },
    } as never);

    await useAgentStore.getState().generateAgentCharacterCard(request);

    const [{ messages }] = vi.mocked(aiChatService.generateJSON).mock.calls[0];
    expect(JSON.stringify(messages)).toContain('诶 你先别信');
  });

  it('only redraws when the text is complete', async () => {
    useAgentStore.setState({
      agentMap: {
        'agent-a': {
          profile: {
            catchphrase: 'Mine',
            characterNotes: [{ description: 'Red.', title: 'Scarf' }],
            mbti: 'INTJ',
            personaTraits: ['Stubborn'],
            zodiac: 'leo',
          },
        },
      },
    });

    await useAgentStore.getState().generateAgentCharacterCard(request);

    expect(aiChatService.generateJSON).not.toHaveBeenCalled();
    expect(sentPrompt()).toContain('Scarf: Red.');
  });

  it('keeps text edited while the sheet was being drawn', async () => {
    vi.mocked(generationService.getGenerationStatus).mockImplementationOnce(async () => {
      await useAgentStore
        .getState()
        .updateAgentProfileById('agent-a', { catchphrase: 'Edited', mbti: undefined });
      return {
        generation: { asset: { url: 'https://example.com/sheet.webp' } },
        status: AsyncTaskStatus.Success,
      } as never;
    });

    await useAgentStore.getState().generateAgentCharacterCard(request);

    const profile = useAgentStore.getState().agentMap['agent-a']?.profile;
    expect(profile).toMatchObject({
      catchphrase: 'Edited',
      characterSheet: 'https://example.com/sheet.webp',
    });
    expect(profile).not.toHaveProperty('mbti');
  });

  it('does not start the drawing when it was cancelled while the text was being saved', async () => {
    useAgentStore.setState({
      updateAgentMetaById: vi.fn(async () => {
        await useAgentStore.getState().cancelAgentArtworkGeneration('agent-a');
      }),
    });

    await useAgentStore.getState().generateAgentCharacterCard(request);

    expect(imageService.createImage).not.toHaveBeenCalled();
    expect(useAgentStore.getState().agentArtworkGenerationMap).toEqual({});
  });

  it('keeps the written text when the drawing fails, so a retry only draws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(imageService.createImage).mockRejectedValueOnce(new Error('No quota'));

    await expect(useAgentStore.getState().generateAgentCharacterCard(request)).rejects.toThrow(
      'No quota',
    );

    expect(useAgentStore.getState().agentMap['agent-a']?.profile?.catchphrase).toBe(
      written.catchphrase,
    );
    expect(useAgentStore.getState().agentArtworkGenerationMap['agent-a']).toEqual({
      error: 'No quota',
      kind: 'sheet',
      status: 'error',
    });
  });

  it.each([
    [['1:1', '4:3', '16:9'], '4:3'],
    [['16:9', '9:16', '1:1'], '16:9'],
    [['1:1', '9:16'], '1:1'],
  ])('asks for a sheet ratio the model supports: %j gives %s', async (ratios, expected) => {
    vi.mocked(getAiInfraStoreState).mockReturnValue({
      enabledImageModelList: [
        {
          children: [
            {
              abilities: {},
              id: 'some-image-model',
              parameters: {
                aspectRatio: { default: '1:1', enum: ratios },
                prompt: { default: '' },
              },
            },
          ],
          id: 'qwen',
          name: 'Qwen',
          source: 'builtin',
        },
      ],
    } as unknown as ReturnType<typeof getAiInfraStoreState>);

    await useAgentStore.getState().generateAgentCharacterCard(request);

    const [{ params }] = vi.mocked(imageService.createImage).mock.calls[0];
    expect(params).toMatchObject({ aspectRatio: expected });
  });
});
