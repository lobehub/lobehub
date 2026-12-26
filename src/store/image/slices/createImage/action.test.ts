import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { imageService } from '@/services/image';
import { useImageStore } from '@/store/image';

const { isGenerationPromptModerationErrorMock, toastErrorMock } = vi.hoisted(() => ({
  isGenerationPromptModerationErrorMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toast: { error: toastErrorMock },
}));

// Mock external dependencies
vi.mock('@/business/client/isGenerationPromptModerationError', () => ({
  isGenerationPromptModerationError: isGenerationPromptModerationErrorMock,
}));

vi.mock('@/services/image', () => ({
  imageService: {
    createImage: vi.fn().mockResolvedValue({
      success: true,
      data: {
        batch: {
          generationTopicId: 'test-topic-id',
          provider: 'test-provider',
          model: 'test-model',
          prompt: 'test prompt',
          width: 1024,
          height: 1024,
          userId: 'test-user',
          id: 'batch-id',
          accessedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ratio: null,
          config: {},
        },
        generations: [],
      },
    }),
  },
}));

const mockImageService = vi.mocked(imageService);

describe('CreateImageAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset to initial state with proper defaults
    const initialState = useImageStore.getState();
    useImageStore.setState({
      ...initialState,
      blockedPrompt: undefined,
      isCreating: false,
      isCreatingWithNewTopic: false,
      activeGenerationTopicId: 'active-topic-id',
      parameters: { prompt: 'test prompt', width: 1024, height: 1024 },
      provider: 'test-provider',
      model: 'test-model',
      imageNum: 4,
      generationBatchesMap: {
        'active-topic-id': [
          {
            id: 'batch-id',
            provider: 'batch-provider',
            model: 'batch-model',
            config: { prompt: 'batch prompt' },
            generations: [{}, {}, {}, {}], // 4 generations to match expected imageNum
            createdAt: new Date(),
            prompt: 'batch prompt',
          } as any,
        ],
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('createImage', () => {
    it('submits GIF without static settings and restores them on PNG output', async () => {
      useImageStore.setState({
        model: 'gpt-image-2.6-flare',
        parameters: {
          background: 'transparent',
          prompt: 'animated fixture',
          outputFormat: 'png',
          size: '1536x1024',
        },
        refreshGenerationBatches: vi.fn().mockResolvedValue(undefined),
      });

      useImageStore.getState().setParamOnInput('outputFormat', 'gif');
      await useImageStore.getState().createImage();

      expect(mockImageService.createImage.mock.lastCall?.[0].params).toEqual({
        prompt: 'animated fixture',
        outputFormat: 'gif',
      });
      expect(useImageStore.getState().parameters.size).toBe('1536x1024');

      useImageStore.getState().setParamOnInput('outputFormat', 'png');
      useImageStore.getState().setParamOnInput('prompt', 'static fixture');
      await useImageStore.getState().createImage();

      expect(mockImageService.createImage.mock.lastCall?.[0].params).toEqual({
        background: 'transparent',
        prompt: 'static fixture',
        outputFormat: 'png',
        size: '1536x1024',
      });
    });

    it('submits a layer decomposition once even when several images are selected', async () => {
      useImageStore.setState({
        parameters: { imageTask: 'layers', imageUrls: ['files/poster.png'], prompt: 'split' },
        parametersSchema: {
          imageTask: { default: 'generate', enum: ['generate', 'layers'] },
          imageUrls: { default: [] },
          prompt: { default: '' },
        },
        refreshGenerationBatches: vi.fn().mockResolvedValue(undefined),
      });

      await useImageStore.getState().createImage();

      expect(mockImageService.createImage.mock.lastCall?.[0]).toMatchObject({
        imageNum: 1,
        params: { imageTask: 'layers' },
      });
    });

    it('should create image with existing topic', async () => {
      const { result } = renderHook(() => useImageStore());
      const mockRefreshGenerationBatches = vi.fn().mockResolvedValue(undefined);

      // Set up store state
      act(() => {
        useImageStore.setState({
          refreshGenerationBatches: mockRefreshGenerationBatches,
        });
      });

      await act(async () => {
        await result.current.createImage();
      });

      // Verify state changes
      expect(result.current.isCreating).toBe(false);
      expect(result.current.isCreatingWithNewTopic).toBe(false);

      // Verify service calls
      expect(mockImageService.createImage).toHaveBeenCalledWith({
        generationTopicId: 'active-topic-id',
        provider: 'test-provider',
        model: 'test-model',
        imageNum: 4,
        params: { prompt: 'test prompt', width: 1024, height: 1024 },
      });

      // Verify refresh was called
      expect(mockRefreshGenerationBatches).toHaveBeenCalled();

      // Verify prompt is cleared after successful image creation
      expect(result.current.parameters?.prompt).toBe('');
    });

    it('should create new topic when no active topic exists', async () => {
      const mockCreateGenerationTopic = vi.fn().mockResolvedValue('new-topic-id');
      const mockSwitchGenerationTopic = vi.fn();
      const mockSetTopicBatchLoaded = vi.fn();

      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          activeGenerationTopicId: '', // No active topic
          createGenerationTopic: mockCreateGenerationTopic,
          switchGenerationTopic: mockSwitchGenerationTopic,
          setTopicBatchLoaded: mockSetTopicBatchLoaded,
        });
      });

      await act(async () => {
        await result.current.createImage();
      });

      // Verify state changes
      expect(result.current.isCreating).toBe(false);
      expect(result.current.isCreatingWithNewTopic).toBe(false);

      // Verify topic creation
      expect(mockCreateGenerationTopic).toHaveBeenCalledWith(['test prompt']);
      expect(mockSetTopicBatchLoaded).toHaveBeenCalledWith('new-topic-id');
      expect(mockSwitchGenerationTopic).toHaveBeenCalledWith('new-topic-id');

      // Verify service call with new topic id
      expect(mockImageService.createImage).toHaveBeenCalledWith({
        generationTopicId: 'new-topic-id',
        provider: 'test-provider',
        model: 'test-model',
        imageNum: 4,
        params: { prompt: 'test prompt', width: 1024, height: 1024 },
      });

      // Verify prompt is cleared after successful image creation
      expect(result.current.parameters?.prompt).toBe('');
    });

    it('should throw error when parameters is not initialized', async () => {
      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          parameters: undefined, // Set parameters to undefined
        });
      });

      await expect(
        act(async () => {
          await result.current.createImage();
        }),
      ).rejects.toThrow('parameters is not initialized');
    });

    it('should throw error when prompt is empty', async () => {
      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          parameters: {
            prompt: '', // Empty prompt
            width: 1024,
            height: 1024,
          },
        });
      });

      await expect(
        act(async () => {
          await result.current.createImage();
        }),
      ).rejects.toThrow('prompt is empty');
    });

    it('should handle service error', async () => {
      const error = new Error('Service error');
      mockImageService.createImage.mockRejectedValueOnce(error);

      const mockRefreshGenerationBatches = vi.fn();
      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          refreshGenerationBatches: mockRefreshGenerationBatches,
        });
      });

      await expect(
        act(async () => {
          await result.current.createImage();
        }),
      ).rejects.toThrow('Service error');

      // The service should have been called before the error
      expect(mockImageService.createImage).toHaveBeenCalled();
      expect(isGenerationPromptModerationErrorMock).toHaveBeenCalledWith(error);

      // Verify prompt is NOT cleared when error occurs
      expect(result.current.parameters?.prompt).toBe('test prompt');
    });

    it('should handle service error with new topic', async () => {
      const error = new Error('Service error');
      mockImageService.createImage.mockRejectedValueOnce(error);

      const mockCreateGenerationTopic = vi.fn().mockResolvedValue('new-topic-id');
      const mockSwitchGenerationTopic = vi.fn();
      const mockSetTopicBatchLoaded = vi.fn();

      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          activeGenerationTopicId: '', // No active topic
          createGenerationTopic: mockCreateGenerationTopic,
          switchGenerationTopic: mockSwitchGenerationTopic,
          setTopicBatchLoaded: mockSetTopicBatchLoaded,
        });
      });

      let caught: unknown;
      await act(async () => {
        try {
          await result.current.createImage();
        } catch (e) {
          caught = e;
        }
      });
      expect((caught as Error)?.message).toBe('Service error');

      // Verify topic was created before the error
      expect(mockCreateGenerationTopic).toHaveBeenCalled();
      expect(mockSwitchGenerationTopic).toHaveBeenCalled();
      expect(isGenerationPromptModerationErrorMock).toHaveBeenCalledWith(error);

      // Verify prompt is NOT cleared when error occurs
      expect(result.current.parameters?.prompt).toBe('test prompt');
    });

    it('should keep a moderation-rejected prompt for the inline notice', async () => {
      const error = new Error('blocked');
      mockImageService.createImage.mockRejectedValueOnce(error);
      isGenerationPromptModerationErrorMock.mockReturnValueOnce(true);

      const { result } = renderHook(() => useImageStore());

      await expect(
        act(async () => {
          await result.current.createImage();
        }),
      ).rejects.toThrow('blocked');

      // A rejected act does not re-render the hook, so read the store directly.
      expect(useImageStore.getState().blockedPrompt).toBe('test prompt');
      expect(useImageStore.getState().parameters?.prompt).toBe('test prompt');
      expect(toastErrorMock).not.toHaveBeenCalled();

      act(() => {
        useImageStore.getState().dismissBlockedPrompt();
      });
      expect(useImageStore.getState().blockedPrompt).toBeUndefined();
    });

    it('should clear a previous moderation rejection when submitting again', async () => {
      act(() => {
        useImageStore.setState({
          blockedPrompt: 'test prompt',
          refreshGenerationBatches: vi.fn().mockResolvedValue(undefined),
        });
      });
      const { result } = renderHook(() => useImageStore());

      await act(async () => {
        await result.current.createImage();
      });

      expect(useImageStore.getState().blockedPrompt).toBeUndefined();
    });

    it('should not mark the prompt as blocked for other errors', async () => {
      mockImageService.createImage.mockRejectedValueOnce(new Error('Service error'));
      const { result } = renderHook(() => useImageStore());

      await expect(
        act(async () => {
          await result.current.createImage();
        }),
      ).rejects.toThrow('Service error');

      expect(useImageStore.getState().blockedPrompt).toBeUndefined();
    });

    it('should clear prompt input after successful image creation', async () => {
      const mockRefreshGenerationBatches = vi.fn().mockResolvedValue(undefined);
      const { result } = renderHook(() => useImageStore());

      // Set initial prompt value
      act(() => {
        useImageStore.setState({
          parameters: { prompt: 'detailed landscape artwork', width: 1024, height: 1024 },
          refreshGenerationBatches: mockRefreshGenerationBatches,
        });
      });

      // Verify initial prompt is set
      expect(result.current.parameters?.prompt).toBe('detailed landscape artwork');

      // Create image
      await act(async () => {
        await result.current.createImage();
      });

      // Verify prompt is cleared
      expect(result.current.parameters?.prompt).toBe('');

      // Verify other parameters remain unchanged
      expect(result.current.parameters?.width).toBe(1024);
      expect(result.current.parameters?.height).toBe(1024);
    });
  });

  describe('recreateImage', () => {
    it('keeps a batch with missing configuration without queuing a replacement', async () => {
      const batch = useImageStore.getState().generationBatchesMap['active-topic-id'][0];
      const removeGenerationBatch = vi.fn();
      useImageStore.setState({
        generationBatchesMap: { 'active-topic-id': [{ ...batch, config: undefined }] },
        removeGenerationBatch,
      });

      await expect(useImageStore.getState().recreateImage('batch-id')).rejects.toThrow(
        'Generation batch configuration is missing',
      );

      expect(mockImageService.createImage).not.toHaveBeenCalled();
      expect(removeGenerationBatch).not.toHaveBeenCalled();
      expect(useImageStore.getState().generationBatchesMap['active-topic-id'][0].id).toBe(
        'batch-id',
      );
      expect(useImageStore.getState().isCreating).toBe(false);
    });

    it.each(['gif', 'png'])(
      'preserves the effective size when recreating a saved %s batch',
      async (outputFormat) => {
        const batch = useImageStore.getState().generationBatchesMap['active-topic-id'][0];
        const historicalConfig = {
          background: 'opaque',
          prompt: 'historical image fixture',
          outputFormat,
          size: '1024x1024',
        };
        useImageStore.setState({
          generationBatchesMap: {
            'active-topic-id': [
              { ...batch, model: 'gpt-image-2.6-sunburst', config: historicalConfig },
            ],
          },
          removeGenerationBatch: vi.fn().mockResolvedValue(undefined),
          refreshGenerationBatches: vi.fn().mockResolvedValue(undefined),
        });

        await useImageStore.getState().recreateImage('batch-id');

        expect(mockImageService.createImage.mock.lastCall?.[0].params).toEqual(
          outputFormat === 'gif'
            ? { prompt: historicalConfig.prompt, outputFormat }
            : historicalConfig,
        );
        expect(historicalConfig.size).toBe('1024x1024');
      },
    );

    it('should recreate image successfully', async () => {
      const mockRefreshGenerationBatches = vi.fn().mockResolvedValue(undefined);
      const mockRemoveGenerationBatch = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          refreshGenerationBatches: mockRefreshGenerationBatches,
          removeGenerationBatch: mockRemoveGenerationBatch,
        });
      });

      // Get batch to verify imageNum uses batch.generations.length
      const batch = result.current.generationBatchesMap['active-topic-id']?.[0];
      const expectedImageNum = batch?.generations.length ?? 0;

      await act(async () => {
        await result.current.recreateImage('batch-id');
      });

      // Verify state changes
      expect(result.current.isCreating).toBe(false);

      // Verify batch removal
      expect(mockRemoveGenerationBatch).toHaveBeenCalledWith('batch-id', 'active-topic-id');

      // Verify service call uses batch.generations.length for imageNum
      expect(mockImageService.createImage).toHaveBeenCalledWith({
        generationTopicId: 'active-topic-id',
        provider: 'batch-provider',
        model: 'batch-model',
        imageNum: expectedImageNum,
        params: { prompt: 'batch prompt' },
      });

      // Verify refresh was called
      expect(mockRefreshGenerationBatches).toHaveBeenCalled();
    });

    it('should preserve requestedModelId when recreating a dynamically routed batch', async () => {
      const mockRemoveGenerationBatch = vi.fn().mockResolvedValue(undefined);
      const mockRefreshGenerationBatches = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(() => useImageStore());
      const existingBatch = result.current.generationBatchesMap['active-topic-id']?.[0];
      if (!existingBatch) throw new Error('Expected test batch');

      act(() => {
        useImageStore.setState({
          generationBatchesMap: {
            'active-topic-id': [
              {
                ...existingBatch,
                requestedModelId: 'virtual-auto',
              },
            ],
          },
          refreshGenerationBatches: mockRefreshGenerationBatches,
          removeGenerationBatch: mockRemoveGenerationBatch,
        });
      });

      await act(async () => {
        await result.current.recreateImage('batch-id');
      });

      expect(mockImageService.createImage).toHaveBeenCalledWith({
        generationTopicId: 'active-topic-id',
        imageNum: existingBatch.generations.length,
        model: 'virtual-auto',
        params: { prompt: 'batch prompt' },
        provider: 'batch-provider',
      });
    });

    it('should throw error when no active topic', async () => {
      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          activeGenerationTopicId: '', // No active topic
        });
      });

      await expect(
        act(async () => {
          await result.current.recreateImage('batch-id');
        }),
      ).rejects.toThrow('No active generation topic');
    });

    it('should handle service error', async () => {
      const error = new Error('Service error');
      mockImageService.createImage.mockRejectedValueOnce(error);

      const mockRefreshGenerationBatches = vi.fn();
      const mockRemoveGenerationBatch = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          refreshGenerationBatches: mockRefreshGenerationBatches,
          removeGenerationBatch: mockRemoveGenerationBatch,
        });
      });

      let caught: unknown;
      await act(async () => {
        try {
          await result.current.recreateImage('batch-id');
        } catch (e) {
          caught = e;
        }
      });
      expect((caught as Error)?.message).toBe('Service error');

      // The original batch survives a rejected regeneration
      expect(mockRemoveGenerationBatch).not.toHaveBeenCalled();
      expect(isGenerationPromptModerationErrorMock).toHaveBeenCalledWith(error);
    });

    it('should toast a moderation rejection instead of marking the input', async () => {
      mockImageService.createImage.mockRejectedValueOnce(new Error('blocked'));
      isGenerationPromptModerationErrorMock.mockReturnValueOnce(true);
      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({ removeGenerationBatch: vi.fn().mockResolvedValue(undefined) });
      });

      let caught: unknown;
      await act(async () => {
        try {
          await result.current.recreateImage('batch-id');
        } catch (e) {
          caught = e;
        }
      });
      expect((caught as Error)?.message).toBe('blocked');
      expect(toastErrorMock).toHaveBeenCalledTimes(1);
      expect(useImageStore.getState().blockedPrompt).toBeUndefined();
    });

    it('should handle batch removal error', async () => {
      const error = new Error('Removal error');
      const mockRemoveGenerationBatch = vi.fn().mockRejectedValueOnce(error);
      const mockRefreshGenerationBatches = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(() => useImageStore());

      act(() => {
        useImageStore.setState({
          refreshGenerationBatches: mockRefreshGenerationBatches,
          removeGenerationBatch: mockRemoveGenerationBatch,
        });
      });

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // The replacement is already queued, so a failed cleanup must not fail the regenerate
      await act(async () => {
        await result.current.recreateImage('batch-id');
      });

      expect(mockImageService.createImage).toHaveBeenCalled();
      expect(mockRefreshGenerationBatches).toHaveBeenCalled();
      expect(result.current.isCreating).toBe(false);
      consoleErrorSpy.mockRestore();
    });
  });
});
