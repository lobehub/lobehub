import { AsyncTaskErrorType, AsyncTaskStatus } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { ImageGenerationRuntimeService } from './index';
import { ImageGenerationExecutionRuntime } from './index';

const DEFAULT_IMAGE_GENERATION_MODEL = 'image-model-1';
const DEFAULT_IMAGE_GENERATION_PROVIDER = 'provider-1';

const modelParameters = {
  prompt: { default: '' },
  size: {
    default: '1024x1024',
    enum: ['1024x1024', '1536x1024'],
  },
};

const successStatus = {
  asyncTaskId: 'task-1',
  error: null,
  generation: {
    asset: {
      type: 'image',
      url: 'https://cdn.example.com/image.png',
    },
    asyncTaskId: 'task-1',
    createdAt: new Date(),
    id: 'generation-1',
    seed: null,
    task: {
      id: 'task-1',
      status: AsyncTaskStatus.Success,
    },
  },
  generationId: 'generation-1',
  status: AsyncTaskStatus.Success,
};

const createService = (
  overrides: Partial<ImageGenerationRuntimeService> = {},
): ImageGenerationRuntimeService => ({
  createGenerationTopic: vi.fn().mockResolvedValue('topic-1'),
  createImage: vi.fn().mockResolvedValue({
    data: {
      batch: { id: 'batch-1' },
      generations: [
        {
          asyncTaskId: 'task-1',
          id: 'generation-1',
        },
      ],
    },
    success: true,
  }),
  getGenerationStatus: vi.fn().mockResolvedValue(successStatus),
  listImageModels: vi.fn().mockResolvedValue({
    providers: [
      {
        id: DEFAULT_IMAGE_GENERATION_PROVIDER,
        models: [
          {
            description: 'A fast image generation and editing model.',
            displayName: 'GPT Image 2',
            id: DEFAULT_IMAGE_GENERATION_MODEL,
            parameters: modelParameters,
          },
        ],
        name: 'Provider 1',
      },
    ],
    totalModels: 1,
  }),
  ...overrides,
});

describe('ImageGenerationExecutionRuntime', () => {
  it('lists available image models with descriptions and parameter hints', async () => {
    const runtime = new ImageGenerationExecutionRuntime(createService());

    const result = await runtime.listImageModels();

    expect(result.success).toBe(true);
    expect(result.content).toContain(DEFAULT_IMAGE_GENERATION_MODEL);
    expect(result.content).toContain('Description: A fast image generation and editing model.');
    expect(result.content).toContain('parameters: prompt, size');
    expect(result.state).toMatchObject({
      providers: [
        {
          models: [
            {
              description: 'A fast image generation and editing model.',
            },
          ],
        },
      ],
    });
  });

  it('returns model parameter defaults for a provider/model pair', async () => {
    const runtime = new ImageGenerationExecutionRuntime(createService());

    const result = await runtime.getImageModelParameters({
      model: DEFAULT_IMAGE_GENERATION_MODEL,
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({
      defaultValues: {
        prompt: '',
        size: '1024x1024',
      },
      model: DEFAULT_IMAGE_GENERATION_MODEL,
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });
    expect(result.content).toContain('Complete parameter schema');
    expect(result.content).toContain('"enum": [');
    expect(result.content).toContain('"1536x1024"');
  });

  it('returns parameters for a model card without a prompt entry', async () => {
    const parameters = { size: { default: '1024x1024', enum: ['1024x1024'] } };
    const service = createService({
      listImageModels: vi.fn().mockResolvedValue({
        providers: [
          {
            id: DEFAULT_IMAGE_GENERATION_PROVIDER,
            models: [{ id: DEFAULT_IMAGE_GENERATION_MODEL, parameters }],
          },
        ],
        totalModels: 1,
      }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.getImageModelParameters({
      model: DEFAULT_IMAGE_GENERATION_MODEL,
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({ defaultValues: { size: '1024x1024' }, parameters });
  });

  it('titles the topic with the user request and forwards it for model routing', async () => {
    const service = createService();
    const runtime = new ImageGenerationExecutionRuntime(service);

    await runtime.generateImage({
      prompt: 'Hyper-realistic editorial photograph of a golden retriever, 35mm film',
      userRequest: '  画一只金毛  ',
      waitUntilComplete: false,
    });

    expect(service.createGenerationTopic).toHaveBeenCalledWith('image', '画一只金毛');
    expect(service.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.not.objectContaining({ userRequest: expect.anything() }),
        userRequest: '画一只金毛',
      }),
    );
  });

  it('delegates omitted model and provider to createImage and uses batch resolution', async () => {
    const service = createService({
      createImage: vi.fn().mockResolvedValue({
        data: {
          batch: {
            id: 'batch-1',
            model: 'routed-image-model',
            provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
          },
          generations: [
            {
              asyncTaskId: 'task-1',
              id: 'generation-1',
            },
          ],
        },
        success: true,
      }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ prompt: 'A compact workbench UI' });

    expect(result.success).toBe(true);
    expect(service.listImageModels).toHaveBeenCalledWith({
      limit: 200,
      provider: undefined,
    });
    expect(service.createGenerationTopic).toHaveBeenCalledWith('image', 'A compact workbench UI');
    expect(service.createImage).toHaveBeenCalledWith({
      generationTopicId: 'topic-1',
      imageNum: 1,
      model: undefined,
      params: {
        prompt: 'A compact workbench UI',
      },
      provider: undefined,
    });
    expect(service.getGenerationStatus).toHaveBeenCalledWith({
      asyncTaskId: 'task-1',
      generationId: 'generation-1',
    });
    expect(result.state).toMatchObject({
      batchId: 'batch-1',
      generations: [
        {
          asset: {
            url: 'https://cdn.example.com/image.png',
          },
          asyncTaskId: 'task-1',
          generationId: 'generation-1',
          status: AsyncTaskStatus.Success,
        },
      ],
      model: 'routed-image-model',
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });
    expect(result.content).toContain('https://cdn.example.com/image.png');
    expect(result.content).not.toContain('imageUrl=https://cdn.example.com/image.png');
    expect(result.content).toContain('Copy them exactly');
    expect(result.content).toContain('![Generated image 1](https://cdn.example.com/image.png)');
  });

  it('delegates an explicitly requested provider without model to createImage', async () => {
    const service = createService();
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({
      prompt: 'A compact workbench UI',
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });

    expect(result.success).toBe(true);
    expect(service.listImageModels).toHaveBeenCalledWith({
      limit: 200,
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });
    expect(service.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: undefined,
        provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
      }),
    );
  });

  it('resolves the provider for an explicitly requested model', async () => {
    const service = createService({
      listImageModels: vi.fn().mockResolvedValue({
        providers: [
          {
            id: 'provider-2',
            models: [{ id: 'requested-model' }],
          },
        ],
        totalModels: 1,
      }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({
      model: 'requested-model',
      prompt: 'A compact workbench UI',
    });

    expect(result.success).toBe(true);
    expect(service.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'requested-model',
        provider: 'provider-2',
      }),
    );
  });

  it('passes through a server-routed virtual model without requiring a concrete card match', async () => {
    const service = createService({
      isServerRoutedModel: ({ model, provider }) =>
        model === 'virtual-auto' && (!provider || provider === DEFAULT_IMAGE_GENERATION_PROVIDER),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const omittedProviderResult = await runtime.generateImage({
      model: 'virtual-auto',
      prompt: 'A studio product shot',
    });
    expect(omittedProviderResult.success).toBe(true);
    expect(service.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'virtual-auto',
        provider: undefined,
      }),
    );

    const explicitProviderResult = await runtime.generateImage({
      model: 'virtual-auto',
      prompt: 'A studio product shot',
      provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
    });
    expect(explicitProviderResult.success).toBe(true);
    expect(service.createImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'virtual-auto',
        provider: DEFAULT_IMAGE_GENERATION_PROVIDER,
      }),
    );

    const otherProviderResult = await runtime.generateImage({
      model: 'virtual-auto',
      prompt: 'A studio product shot',
      provider: 'other-provider',
    });
    expect(otherProviderResult.success).toBe(false);
    expect(otherProviderResult.error?.type).toBe('ImageModelNotFound');
  });

  it('rejects an unavailable explicit provider and model before creating a topic', async () => {
    const service = createService({
      listImageModels: vi.fn().mockResolvedValue({ providers: [], totalModels: 0 }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({
      model: 'disabled-model',
      prompt: 'A compact workbench UI',
      provider: 'disabled-provider',
    });

    expect(service.listImageModels).toHaveBeenCalledWith({
      limit: 200,
      provider: 'disabled-provider',
    });
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('ImageModelNotFound');
    expect(result.content).toContain(
      'No enabled image generation model matched disabled-provider/disabled-model',
    );
    expect(service.createGenerationTopic).not.toHaveBeenCalled();
    expect(service.createImage).not.toHaveBeenCalled();
  });

  it('fails before creating a topic when no enabled image model is available', async () => {
    const service = createService({
      listImageModels: vi.fn().mockResolvedValue({ providers: [], totalModels: 0 }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ prompt: 'A compact workbench UI' });

    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('ImageModelNotFound');
    expect(result.content).toContain('No enabled image generation model is available');
    expect(service.createGenerationTopic).not.toHaveBeenCalled();
  });

  it('can return task ids immediately when waiting is disabled', async () => {
    const service = createService();
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({
      prompt: 'A compact workbench UI',
      waitUntilComplete: false,
    });

    expect(result.success).toBe(true);
    expect(service.getGenerationStatus).not.toHaveBeenCalled();
    expect(result.content).toContain('Use getImageGenerationStatus');
    expect(result.state).toMatchObject({
      generations: [{ asyncTaskId: 'task-1', generationId: 'generation-1' }],
      waitUntilComplete: false,
    });
  });

  it('returns processing state when blocking wait times out', async () => {
    vi.useFakeTimers();
    try {
      const service = createService({
        getGenerationStatus: vi.fn().mockResolvedValue({
          asyncTaskId: 'task-1',
          error: null,
          generation: null,
          generationId: 'generation-1',
          status: AsyncTaskStatus.Processing,
        }),
      });
      const runtime = new ImageGenerationExecutionRuntime(service);

      const promise = runtime.generateImage({
        prompt: 'A compact workbench UI',
        waitTimeoutMs: 1000,
      });

      await vi.advanceTimersByTimeAsync(1000);
      const result = await promise;

      expect(result.success).toBe(true);
      expect(result.content).toContain('still processing');
      expect(result.state).toMatchObject({
        generations: [
          {
            asyncTaskId: 'task-1',
            generationId: 'generation-1',
            status: AsyncTaskStatus.Processing,
          },
        ],
        waitTimedOut: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps generated task ids when waiting for status fails after task creation', async () => {
    const service = createService({
      getGenerationStatus: vi.fn().mockRejectedValue(new Error('network timeout')),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ prompt: 'A compact workbench UI' });

    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(service.createImage).toHaveBeenCalledTimes(1);
    expect(result.content).toContain('latest status could not be checked');
    expect(result.content).toContain('Use getImageGenerationStatus later');
    expect(result.state).toMatchObject({
      batchId: 'batch-1',
      generations: [{ asyncTaskId: 'task-1', generationId: 'generation-1' }],
      generationTopicId: 'topic-1',
      waitError: 'network timeout',
    });
  });

  it('propagates cancellation while polling instead of returning a successful tool result', async () => {
    const abortController = new AbortController();
    const service = createService({
      getGenerationStatus: vi.fn().mockImplementation(async () => {
        abortController.abort();
        return {
          asyncTaskId: 'task-1',
          error: null,
          generation: null,
          generationId: 'generation-1',
          status: AsyncTaskStatus.Processing,
        };
      }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    await expect(
      runtime.generateImage(
        { prompt: 'A compact workbench UI' },
        { signal: abortController.signal },
      ),
    ).rejects.toThrow('Image generation wait was aborted');
  });

  it('returns the persisted async-task error and stops execution on terminal account/workspace errors', async () => {
    for (const errorName of [
      AsyncTaskErrorType.FreePlanLimit,
      AsyncTaskErrorType.SubscriptionPlanLimit,
      AsyncTaskErrorType.WorkspaceFrozenByAdmin,
      AsyncTaskErrorType.WorkspaceFrozenByRiskControl,
    ]) {
      const service = createService({
        getGenerationStatus: vi.fn().mockResolvedValue({
          asyncTaskId: 'task-1',
          error: {
            body: { detail: 'Insufficient budget to perform this operation' },
            name: errorName,
          },
          generation: null,
          generationId: 'generation-1',
          status: AsyncTaskStatus.Error,
        }),
      });
      const runtime = new ImageGenerationExecutionRuntime(service);

      const result = await runtime.generateImage({ prompt: 'A compact workbench UI' });

      expect(result.success).toBe(false);
      expect(result.stop).toBe(true);
      expect(result.error?.type).toBe('ImageGenerationFailed');
      expect(result.content).toContain('finished with errors');
      expect(result.content).toContain('Insufficient budget to perform this operation');
    }
  });

  it('does not stop execution on non-account generation errors so the assistant can respond', async () => {
    const service = createService({
      getGenerationStatus: vi.fn().mockResolvedValue({
        asyncTaskId: 'task-1',
        error: {
          body: { detail: 'Upstream model timeout' },
          name: AsyncTaskErrorType.ServerError,
        },
        generation: null,
        generationId: 'generation-1',
        status: AsyncTaskStatus.Error,
      }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ prompt: 'A compact workbench UI' });

    expect(result.success).toBe(false);
    expect(result.stop).toBeUndefined();
    expect(result.error?.type).toBe('ImageGenerationFailed');
  });

  it('stops execution in getImageGenerationStatus on terminal account errors', async () => {
    const runtime = new ImageGenerationExecutionRuntime(
      createService({
        getGenerationStatus: vi.fn().mockResolvedValue({
          asyncTaskId: 'task-1',
          error: {
            body: { detail: 'Insufficient budget' },
            name: AsyncTaskErrorType.SubscriptionPlanLimit,
          },
          generation: null,
          generationId: 'generation-1',
          status: AsyncTaskStatus.Error,
        }),
      }),
    );

    const result = await runtime.getImageGenerationStatus({
      asyncTaskId: 'task-1',
      generationId: 'generation-1',
    });

    expect(result.success).toBe(false);
    expect(result.stop).toBe(true);
  });

  it('keeps running on terminal account errors when stopOnTerminalAccountError is false (older clients)', async () => {
    for (const errorType of [
      AsyncTaskErrorType.SubscriptionPlanLimit,
      AsyncTaskErrorType.WorkspaceFrozenByAdmin,
    ]) {
      const runtime = new ImageGenerationExecutionRuntime(
        createService({
          getGenerationStatus: vi.fn().mockResolvedValue({
            asyncTaskId: 'task-1',
            error: {
              body: { detail: 'Account blocked' },
              name: errorType,
            },
            generation: null,
            generationId: 'generation-1',
            status: AsyncTaskStatus.Error,
          }),
          stopOnTerminalAccountError: false,
        }),
      );

      const generateResult = await runtime.generateImage({ prompt: 'A compact workbench UI' });
      expect(generateResult.success).toBe(false);
      expect(generateResult.stop).toBeUndefined();

      const statusResult = await runtime.getImageGenerationStatus({
        asyncTaskId: 'task-1',
        generationId: 'generation-1',
      });
      expect(statusResult.success).toBe(false);
      expect(statusResult.stop).toBeUndefined();
    }
  });

  it('rejects invalid image counts before creating tasks', async () => {
    const service = createService();
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ imageNum: 9, prompt: 'A poster' });

    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('InvalidToolArguments');
    expect(service.createGenerationTopic).not.toHaveBeenCalled();
  });

  it.each([
    ['upgrade_required', 'delete unused files or upgrade their plan'],
    ['subscription_past_due', 'update their payment method'],
    ['a_later_reason', 'check their storage and billing'],
  ])('tells the model what the storage block %s means', async (reason, advice) => {
    const service = createService({
      createImage: vi.fn().mockRejectedValue(new Error(`storage_block:${reason}`)),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ prompt: 'A poster' });

    expect(result.success).toBe(false);
    expect(result.content).toContain('do not retry with another one');
    expect(result.content).toContain(advice);
    // The card turns the code into the user's own language, so no advice to the model goes there.
    expect(result.error?.message).toBe(`storage_block:${reason}`);
  });

  it('rejects createImage responses without generation task identifiers', async () => {
    const service = createService({
      createImage: vi.fn().mockResolvedValue({
        data: {
          batch: {},
          generations: [{ asyncTaskId: null }],
        },
        success: true,
      }),
    });
    const runtime = new ImageGenerationExecutionRuntime(service);

    const result = await runtime.generateImage({ prompt: 'A compact workbench UI' });

    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('GenerateImageFailed');
    expect(result.content).toContain('generation or async task ids');
    expect(service.getGenerationStatus).not.toHaveBeenCalled();
  });

  it('returns image URL when status succeeds', async () => {
    const runtime = new ImageGenerationExecutionRuntime(
      createService({
        getGenerationStatus: vi.fn().mockResolvedValue(successStatus),
      }),
    );

    const result = await runtime.getImageGenerationStatus({
      asyncTaskId: 'task-1',
      generationId: 'generation-1',
    });

    expect(result.success).toBe(true);
    expect(result.content).toContain('https://cdn.example.com/image.png');
  });

  it('lists decomposition layers so the agent can reuse them', async () => {
    const layeredStatus = {
      ...successStatus,
      generation: {
        ...successStatus.generation,
        asset: {
          ...successStatus.generation.asset,
          layers: [
            {
              thumbnailUrl: 'https://cdn.example.com/l0_t.webp',
              url: 'https://cdn.example.com/l0.jpg',
            },
            {
              thumbnailUrl: 'https://cdn.example.com/l1_t.webp',
              url: 'https://cdn.example.com/l1.png',
            },
          ],
        },
      },
    };
    const runtime = new ImageGenerationExecutionRuntime(
      createService({ getGenerationStatus: vi.fn().mockResolvedValue(layeredStatus) }),
    );

    const status = await runtime.getImageGenerationStatus({
      asyncTaskId: 'task-1',
      generationId: 'generation-1',
    });
    const completed = await runtime.generateImage({ prompt: 'Split the poster' });

    for (const content of [status.content, completed.content]) {
      expect(content).toContain('layer 0: https://cdn.example.com/l0.jpg');
      expect(content).toContain('layer 1: https://cdn.example.com/l1.png');
    }
  });
});
