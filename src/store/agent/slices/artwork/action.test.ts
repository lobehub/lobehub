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

  describe('what a cover shows', () => {
    const drawCover = async (extra: object = {}) => {
      vi.mocked(generationTopicService.createTopic).mockResolvedValue('topic-1');
      vi.mocked(imageService.createImage).mockResolvedValue({
        data: { generations: [{ asyncTaskId: 'task-1', id: 'generation-1' }] },
        success: true,
      } as never);
      vi.mocked(generationService.getGenerationStatus).mockResolvedValue({
        generation: { asset: { url: 'https://example.com/background.webp' } },
        status: AsyncTaskStatus.Success,
      } as never);
      useAgentStore.setState({
        agentMap: {
          [input.id]: {
            profile: { characterNotes: [{ description: 'One a win', title: 'Plums' }] },
          },
        },
        updateAgentMetaById: vi.fn().mockResolvedValue(undefined),
      });
      await useAgentStore
        .getState()
        .generateAgentArtwork({ ...input, kind: 'background', ...extra });

      return vi.mocked(imageService.createImage).mock.calls[0]?.[0].params.prompt;
    };

    it('comes from the character card', async () => {
      vi.mocked(aiChatService.generateJSON).mockResolvedValue({
        data: { places: [' a plum orchard after rain '] },
        tracingId: 'tracing-1',
      });

      expect(await drawCover()).toContain('Paint this place: a plum orchard after rain.');
      const [{ messages, tracing }] = vi.mocked(aiChatService.generateJSON).mock.calls[0];
      expect(messages[1].content).toContain('Plums');
      expect(tracing).toMatchObject({
        scenario: 'agent_cover_place',
        schemaName: 'AgentCoverPlace',
      });
    });

    it('comes from the words of the user when there are any', async () => {
      const prompt = await drawCover({ direction: 'an observatory in the snow' });

      expect(aiChatService.generateJSON).not.toHaveBeenCalled();
      expect(prompt).toContain('an observatory in the snow');
      expect(prompt).not.toContain('Paint this place');
    });

    it.each([
      ['the answer is empty', () => Promise.resolve({ data: { places: [] } })],
      ['the model fails', () => Promise.reject(new Error('No quota'))],
    ])('is still a place when %s', async (_, answer) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(aiChatService.generateJSON).mockImplementation(answer as never);

      expect(await drawCover()).toMatch(/Paint this place: \w/);
    });

    it('is not drawn when it was cancelled while the place was chosen', async () => {
      vi.mocked(aiChatService.generateJSON).mockImplementation(async () => {
        await useAgentStore.getState().cancelAgentArtworkGeneration(input.id);
        throw new DOMException('Aborted', 'AbortError');
      });
      await drawCover();

      expect(imageService.createImage).not.toHaveBeenCalled();
      expect(useAgentStore.getState().agentArtworkGenerationMap[input.id]).toBeUndefined();
    });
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
    voice: { heading: 'It says things like:', withOpening: true, withStyle: true },
  };
  /** Nothing left to write about how it talks. */
  const voiced = {
    chatConfig: { speakingStyle: '诶 你先别信', workingStatusText: '翻反例呢' },
    openingMessage: '说吧 哪句不对劲',
    openingQuestions: ['帮我挑挑这份方案的毛病'],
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
      agentMap: { 'agent-a': { ...voiced, name: 'Coco', profile: { mbti: 'INTJ' } } },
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
      agentMap: { 'agent-a': { ...voiced, name: 'Coco' } },
    } as never);

    await useAgentStore.getState().generateAgentCharacterCard(request);

    const [{ messages }] = vi.mocked(aiChatService.generateJSON).mock.calls[0];
    expect(JSON.stringify(messages)).toContain('诶 你先别信');
  });

  it('only redraws when the text is complete', async () => {
    useAgentStore.setState({
      agentMap: {
        'agent-a': {
          ...voiced,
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

  describe('the voice', () => {
    const answers: Record<string, unknown> = {
      AgentSpeakingLines: {
        lines: ['诶 这个数不对吧', '你先别急着信', '我去翻翻', '行 有戏', '啊？就这'],
        typing: '不打句号',
      },
      AgentVoiceSetup: {
        openingMessage: '来 说说哪句不对劲',
        openingQuestions: ['查一下 [[论文链接]] 的结论', '怎么看一个实验靠不靠谱'],
        workingStatus: '翻反例呢',
      },
    };
    const asked = () =>
      vi
        .mocked(aiChatService.generateJSON)
        .mock.calls.map(([params]) => (params as { schema: { name: string } }).schema.name);
    const agent = () => useAgentStore.getState().agentMap['agent-a'];

    beforeEach(() => {
      vi.mocked(aiChatService.generateJSON).mockImplementation(async (params) => ({
        data: answers[(params as { schema: { name: string } }).schema.name] ?? written,
        tracingId: 'trace-1',
      }));
      useAgentStore.setState({
        agentMap: { 'agent-a': { name: 'Coco' } },
        updateAgentConfigById: vi.fn(async (id: string, config: object) => {
          useAgentStore.setState((s) => {
            const before = s.agentMap[id];
            const { chatConfig, ...rest } = config as typeof voiced;
            return {
              agentMap: {
                ...s.agentMap,
                [id]: {
                  ...before,
                  ...rest,
                  chatConfig: { ...before?.chatConfig, ...chatConfig },
                },
              },
            } as never;
          });
        }),
      });
    });

    it('is written before the card, which then follows it', async () => {
      await useAgentStore.getState().generateAgentCharacterCard(request);

      expect(asked()).toEqual(['AgentSpeakingLines', 'AgentVoiceSetup', 'AgentCharacterCard']);
      expect(agent()).toMatchObject({
        chatConfig: {
          speakingStyle:
            '不打句号\n\nIt says things like:\n诶 这个数不对吧\n你先别急着信\n我去翻翻\n行 有戏',
          workingStatusText: '翻反例呢',
        },
        openingMessage: '来 说说哪句不对劲',
        openingQuestions: ['查一下 [[论文链接]] 的结论', '怎么看一个实验靠不靠谱'],
        profile: { characterSheet: 'https://example.com/sheet.webp' },
      });
      const [{ messages }] = vi.mocked(aiChatService.generateJSON).mock.calls[2];
      expect(JSON.stringify(messages)).toContain('诶 这个数不对吧');
    });

    it('fills only what is empty', async () => {
      useAgentStore.setState({
        agentMap: { 'agent-a': { ...voiced, chatConfig: {} } },
      } as never);

      await useAgentStore.getState().generateAgentCharacterCard(request);

      expect(agent()).toMatchObject({
        chatConfig: { workingStatusText: '翻反例呢' },
        openingMessage: voiced.openingMessage,
        openingQuestions: voiced.openingQuestions,
      });
      expect(agent()?.chatConfig?.speakingStyle).toContain('不打句号');
    });

    it('follows a style of the user’s own', async () => {
      const chatConfig = { speakingStyle: '像老北京' };
      useAgentStore.setState({ agentMap: { 'agent-a': { chatConfig } } } as never);

      await useAgentStore.getState().generateAgentCharacterCard(request);

      expect(asked()).toEqual(['AgentVoiceSetup', 'AgentCharacterCard']);
      expect(agent()?.chatConfig).toEqual({ ...chatConfig, workingStatusText: '翻反例呢' });
    });

    it('saves no style or opening for an agent that has no use for them', async () => {
      await useAgentStore.getState().generateAgentCharacterCard({
        ...request,
        voice: { ...request.voice, withOpening: false, withStyle: false },
      });

      expect(agent()?.chatConfig).toEqual({ workingStatusText: '翻反例呢' });
      expect(agent()).not.toHaveProperty('openingMessage');
    });

    it('does not stop the card when it cannot be written', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(aiChatService.generateJSON).mockRejectedValueOnce(new Error('No quota'));
      const onVoiceFailed = vi.fn();

      await useAgentStore.getState().generateAgentCharacterCard({ ...request, onVoiceFailed });

      expect(onVoiceFailed).toHaveBeenCalledOnce();
      expect(agent()?.profile?.characterSheet).toBe('https://example.com/sheet.webp');
    });

    it('is not saved after the generation was cancelled', async () => {
      const onVoiceFailed = vi.fn();
      vi.mocked(aiChatService.generateJSON).mockImplementationOnce(async () => {
        await useAgentStore.getState().cancelAgentArtworkGeneration('agent-a');
        return { data: answers.AgentSpeakingLines, tracingId: 'trace-1' };
      });

      await useAgentStore.getState().generateAgentCharacterCard({ ...request, onVoiceFailed });

      expect(useAgentStore.getState().updateAgentConfigById).not.toHaveBeenCalled();
      expect(imageService.createImage).not.toHaveBeenCalled();
      expect(onVoiceFailed).not.toHaveBeenCalled();
    });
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
