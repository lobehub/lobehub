import { openaiImageModels } from 'model-bank/openai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { imageRouter } from './index';

const mocks = vi.hoisted(() => ({
  asyncCreateImage: vi.fn(),
  chargeBeforeGenerate: vi.fn(),
  getAiProviderModelList: vi.fn(),
  getAiProviderRuntimeState: vi.fn(),
  getHiddenBuiltinModelsForUser: vi.fn(),
  findTopicById: vi.fn(),
  insertValues: [] as unknown[],
  isLobeHubModelAvailable: vi.fn(),
  loadModels: vi.fn(),
  resolveBusinessImageModel: vi.fn(),
  resolveBusinessModelMapping: vi.fn(),
  serverDB: { transaction: vi.fn() },
}));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  ENABLE_BUSINESS_FEATURES: true,
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(async () => mocks.serverDB),
}));

vi.mock('@/database/models/asyncTask', () => ({
  AsyncTaskModel: class {
    update = vi.fn();
  },
}));

vi.mock('@/database/models/generationTopic', () => ({
  GenerationTopicModel: class {
    findById = mocks.findTopicById;
  },
}));

vi.mock('@/database/models/user', () => ({
  UserModel: { findById: vi.fn().mockResolvedValue({ email: 'u@example.com' }) },
}));

vi.mock('@/database/repositories/aiInfra', () => ({
  AiInfraRepos: class {
    getAiProviderModelList = mocks.getAiProviderModelList;
    getAiProviderRuntimeState = mocks.getAiProviderRuntimeState;
  },
}));

vi.mock('@/server/services/aiProviderAccess', () => ({
  getUserScopedAiProviderRuntimeState: (_userId: string, load: () => Promise<unknown>) => load(),
}));

vi.mock('@/server/globalConfig', () => ({
  getServerGlobalConfig: vi.fn(async () => ({ aiProvider: {} })),
}));

vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = vi.fn();
    getKeyFromFullUrl = vi.fn();
  },
}));

vi.mock('@/server/routers/async/caller', () => ({
  createAsyncCaller: vi.fn(async () => ({
    image: { createImage: mocks.asyncCreateImage },
  })),
}));

vi.mock('@/business/server/image-generation/chargeBeforeGenerate', () => ({
  chargeBeforeGenerate: (params: unknown) => mocks.chargeBeforeGenerate(params),
}));

vi.mock('@/business/server/image-generation/chargeAfterGenerate', () => ({
  chargeAfterGenerate: vi.fn(),
}));

vi.mock('@/business/server/image-generation/resolveImageModel', () => ({
  resolveBusinessImageModel: (params: unknown) => mocks.resolveBusinessImageModel(params),
}));

vi.mock('@lobechat/business-model-runtime', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  resolveBusinessModelMapping: (...args: [string, string]) =>
    mocks.resolveBusinessModelMapping(...args),
}));

vi.mock('@/business/server/aiProvider', () => ({
  getHiddenBuiltinModelsForUser: (...args: unknown[]) =>
    mocks.getHiddenBuiltinModelsForUser(...args),
}));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  isLobeHubModelAvailable: (...args: unknown[]) => mocks.isLobeHubModelAvailable(...args),
  loadModels: (...args: unknown[]) => mocks.loadModels(...args),
}));

vi.mock('@/business/server/trpc-middlewares/lambda', () => ({
  checkFileStorageUsage: ({ next }: { next: () => unknown }) => next(),
}));

vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission:
    () =>
    ({ next }: { next: () => unknown }) =>
      next(),
}));

describe('imageRouter.createImage business image model resolution', () => {
  beforeEach(() => {
    mocks.insertValues.length = 0;
    mocks.asyncCreateImage.mockReset().mockResolvedValue(undefined);
    mocks.chargeBeforeGenerate.mockReset().mockResolvedValue(undefined);
    mocks.isLobeHubModelAvailable.mockReset().mockResolvedValue(true);
    mocks.getHiddenBuiltinModelsForUser.mockReset().mockResolvedValue([]);
    mocks.findTopicById.mockReset().mockResolvedValue({ id: 'topic-1', userId: 'user-1' });
    mocks.loadModels.mockReset().mockResolvedValue([]);
    mocks.resolveBusinessImageModel.mockReset().mockResolvedValue(undefined);
    mocks.resolveBusinessModelMapping
      .mockReset()
      .mockImplementation(async (_provider: string, model: string) => ({
        requestedModelId: model,
        resolvedModelId: model,
      }));
    mocks.getAiProviderRuntimeState.mockReset().mockResolvedValue({
      enabledAiModels: [
        { id: 'gpt-image-2.5-sunburst', providerId: 'lobehub', type: 'image' },
        { id: 'gemini-nano-banana-2.1:image', providerId: 'lobehub', type: 'image' },
      ],
      enabledImageAiProviders: [{ id: 'lobehub' }],
    });
    mocks.getAiProviderModelList.mockReset().mockResolvedValue([
      {
        id: 'gpt-image-2.5-sunburst',
        parameters: {
          prompt: { default: '' },
          size: { default: '1024x1024' },
        },
      },
    ]);
    mocks.serverDB.transaction.mockReset().mockImplementation(async (fn: any) => {
      let step = 0;
      const tx = {
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((values: unknown) => {
            mocks.insertValues.push(values);
            const currentStep = step++;
            return {
              returning: vi.fn().mockImplementation(async () => {
                if (currentStep === 0) return [{ id: 'batch-1', ...(values as object) }];
                if (currentStep === 1) return [{ id: 'gen-1' }];
                return [{ id: 'task-1' }];
              }),
            };
          }),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnValue({
            where: vi.fn().mockResolvedValue(undefined),
          }),
        }),
      };
      return fn(tx);
    });
  });

  const createCaller = () =>
    imageRouter.createCaller({
      serverDB: mocks.serverDB as any,
      userId: 'user-1',
    } as any);

  it('uses resolveBusinessImageModel, forwards requestedModelId, and strips incompatible params', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gpt-image-2.5-sunburst',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });

    const result = await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: {
        aspectRatio: '16:9',
        prompt: 'a minimalist logo',
      },
    });

    expect(result.data.batch).toMatchObject({
      model: 'gpt-image-2.5-sunburst',
      provider: 'lobehub',
    });
    expect(mocks.chargeBeforeGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-image-2.5-sunburst',
        provider: 'lobehub',
        requestedModelId: 'virtual-model',
      }),
    );
    // `aspectRatio` is not declared on gpt-image-2.5-sunburst, so dynamic routing strips it.
    expect(mocks.asyncCreateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-image-2.5-sunburst',
        params: { prompt: 'a minimalist logo' },
      }),
    );
    // Persists `requestedModelId` on asyncTask.metadata for async settlement (e.g. Workspace token-billed models).
    expect(mocks.insertValues[2]).toMatchObject({
      metadata: { requestedModelId: 'virtual-model' },
    });
  });

  it('passes the user request and reference count to routing and applies its override params', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gpt-image-2.5-sunburst',
      overrideParams: { quality: 'low' },
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'gpt-image-2.5-sunburst',
        parameters: {
          imageUrls: { default: [] },
          prompt: { default: '' },
          quality: { default: 'auto', enum: ['auto', 'low', 'high'] },
        },
      },
    ]);

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: {
        imageUrl: 'files/a.png',
        imageUrls: ['files/a.png', 'files/b.png', ' '],
        prompt: 'Cinematic editorial photograph merging both photos',
        quality: 'high',
      },
      userRequest: '  merge these two photos ',
    });

    expect(mocks.resolveBusinessImageModel).toHaveBeenCalledWith(
      expect.objectContaining({
        hasReferenceImage: true,
        prompt: 'Cinematic editorial photograph merging both photos',
        referenceImageCount: 2,
        userRequest: 'merge these two photos',
      }),
    );
    // The routed model's pinned params replace the caller's, so `quality: 'high'` cannot raise cost.
    expect(mocks.asyncCreateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ quality: 'low' }),
      }),
    );
    // The user request only informs routing and is not stored on the batch config.
    expect(JSON.stringify(mocks.insertValues)).not.toContain('merge these two photos');
  });

  it('exposes each model reference image limit to routing', async () => {
    mocks.getAiProviderRuntimeState.mockResolvedValue({
      enabledAiModels: [
        {
          id: 'gpt-image-2.5-flare',
          parameters: { imageUrls: { default: [], maxCount: 1 }, prompt: { default: '' } },
          providerId: 'lobehub',
          type: 'image',
        },
        {
          id: 'single-ref',
          parameters: { imageUrl: { default: null }, prompt: { default: '' } },
          providerId: 'lobehub',
          type: 'image',
        },
        {
          id: 'text-only',
          parameters: { prompt: { default: '' } },
          providerId: 'lobehub',
          type: 'image',
        },
        {
          id: 'multi-ref',
          parameters: { imageUrls: { default: [] }, prompt: { default: '' } },
          providerId: 'lobehub',
          type: 'image',
        },
      ],
      enabledImageAiProviders: [{ id: 'lobehub' }],
    });
    mocks.resolveBusinessImageModel.mockImplementation(
      async ({ getEnabledProviderModels }: any) => {
        expect((await getEnabledProviderModels())[0].children).toEqual([
          { id: 'gpt-image-2.5-flare', maxReferenceImages: 1 },
          { id: 'single-ref', maxReferenceImages: 1 },
          { id: 'text-only', maxReferenceImages: 0 },
          { id: 'multi-ref' },
        ]);
        return { model: 'gpt-image-2.5-sunburst', provider: 'lobehub' };
      },
    );

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { prompt: 'a cat' },
    });

    expect(mocks.resolveBusinessImageModel).toHaveBeenCalledOnce();
  });

  it('normalizes single-image imageUrl into imageUrls when the dynamically routed model declares imageUrls', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gpt-image-2.5-sunburst',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'gpt-image-2.5-sunburst',
        parameters: {
          imageUrls: { default: [] },
          prompt: { default: '' },
          size: { default: '1024x1024' },
        },
      },
    ]);

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: {
        aspectRatio: '16:9',
        imageUrl: 'files/source-photo.png',
        prompt: 'change background to blue',
      },
    });

    expect(mocks.asyncCreateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-image-2.5-sunburst',
        params: {
          imageUrls: ['files/source-photo.png'],
          prompt: 'change background to blue',
        },
      }),
    );
  });

  it('rejects unsupported reference images or task directives instead of stripping them on dynamic routing', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gpt-image-2.5-sunburst',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: {
          imageTask: 'layers',
          layerCount: 4,
          prompt: 'split into layers',
        },
      }),
    ).rejects.toThrow(/Unsupported parameters for gpt-image-2\.5-sunburst:.*imageTask/);

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: {
          imageUrl: 'files/source-photo.png',
          prompt: 'edit this photo',
        },
      }),
    ).rejects.toThrow(/Unsupported parameters for gpt-image-2\.5-sunburst:.*imageUrl/);
  });

  it('rejects multi-image imageUrls when dynamically routed to a single-image-only model', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'single-image-model',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'single-image-model',
        parameters: {
          imageUrl: { default: null },
          prompt: { default: '' },
        },
      },
    ]);

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: {
          imageUrls: ['files/a.png', 'files/b.png'],
          prompt: 'blend both images',
        },
      }),
    ).rejects.toThrow(/Unsupported parameters for single-image-model:.*imageUrls/);
  });

  it('rejects merged reference images that exceed the routed model imageUrls maxCount', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gpt-image-2',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'gpt-image-2',
        parameters: {
          imageUrls: { default: [], maxCount: 1 },
          prompt: { default: '' },
        },
      },
    ]);

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: {
          imageUrl: 'files/a.png',
          imageUrls: ['files/b.png'],
          prompt: 'merge both images',
        },
      }),
    ).rejects.toThrow(
      /Too many reference images for gpt-image-2: received 2, maximum supported is 1/,
    );
  });

  it('falls back to default model selection when model is omitted and business slot returns undefined', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue(undefined);

    const result = await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { prompt: 'a mountain sunset' },
    });

    expect(result.data.batch).toMatchObject({
      model: 'gpt-image-2.5-sunburst',
      provider: 'lobehub',
    });
  });

  it('skips loading runtime state when explicit model/provider passes through business slot untouched', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue(undefined);

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      model: 'gpt-image-2.5-sunburst',
      params: { prompt: 'a mountain sunset' },
      provider: 'lobehub',
    });

    expect(mocks.getAiProviderRuntimeState).not.toHaveBeenCalled();
  });

  it.each(['gpt-image-2', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare'])(
    'rejects explicit %s background outside the card enum before charging or scheduling',
    async (model) => {
      mocks.getAiProviderModelList.mockResolvedValue(openaiImageModels);

      await expect(
        createCaller().createImage({
          generationTopicId: 'topic-1',
          imageNum: 1,
          model,
          params: { background: 'blue', prompt: 'sunset' },
          provider: 'openai',
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: expect.stringContaining('background'),
      });
      expect(mocks.chargeBeforeGenerate).not.toHaveBeenCalled();
      expect(mocks.serverDB.transaction).not.toHaveBeenCalled();
      expect(mocks.asyncCreateImage).not.toHaveBeenCalled();
    },
  );

  it.each(['auto', 'opaque', 'transparent'])(
    'forwards explicit background %s',
    async (background) => {
      mocks.getAiProviderModelList.mockResolvedValue(openaiImageModels);
      const params = { background, prompt: 'sunset' };

      await expect(
        createCaller().createImage({
          generationTopicId: 'topic-1',
          imageNum: 1,
          model: 'gpt-image-2',
          params,
          provider: 'openai',
        }),
      ).resolves.toMatchObject({ success: true });
      expect(mocks.asyncCreateImage).toHaveBeenCalledWith(expect.objectContaining({ params }));
    },
  );

  it('sanitizes unsupported enum values (resolution/aspectRatio) after dynamic routing', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gemini-nano-banana-2.1:image',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'gemini-nano-banana-2.1:image',
        parameters: {
          aspectRatio: {
            default: 'auto',
            enum: ['auto', '1:1', '3:4', '4:3', '9:16', '16:9', '21:9'],
          },
          imageUrls: { default: [] },
          prompt: { default: '' },
          resolution: { default: '1K', enum: ['1K', '2K', '4K'] },
        },
      },
    ]);

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: {
        aspectRatio: '1200:630',
        prompt: 'social share banner',
        resolution: '768P',
      },
    });

    // `768P` is not in ['1K', '2K', '4K'] and is stripped; `1200:630` snaps to `16:9`.
    expect(mocks.asyncCreateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-nano-banana-2.1:image',
        params: {
          aspectRatio: '16:9',
          prompt: 'social share banner',
        },
      }),
    );
    expect(mocks.insertValues[0]).toMatchObject({
      config: {
        aspectRatio: '16:9',
        prompt: 'social share banner',
      },
    });
  });

  it('still rejects invalid imageTask values on dynamically routed requests instead of stripping them', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'layer-model',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'layer-model',
        parameters: {
          imageTask: { default: 'generate', enum: ['generate', 'layers'] },
          prompt: { default: '' },
        },
      },
    ]);

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: {
          imageTask: 'svg',
          prompt: 'export vector',
        },
      }),
    ).rejects.toThrow(/Unsupported imageTask: svg/);
  });

  it('falls back to model defaults when a dynamically routed request has multiple unpriced lookup params', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'grok-imagine-image-2.0',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    // Both quality ('auto') and resolution ('4k') are absent from lookup prices while present in
    // the card enum (UI/price-table drift); both must fall back to defaults without failing.
    mocks.getAiProviderModelList.mockResolvedValue([
      {
        id: 'grok-imagine-image-2.0',
        parameters: {
          prompt: { default: '' },
          quality: { default: 'medium', enum: ['auto', 'low', 'medium'] },
          resolution: { default: '1k', enum: ['1k', '2k', '4k'] },
        },
      },
    ]);
    mocks.loadModels.mockResolvedValue([
      {
        id: 'grok-imagine-image-2.0',
        parameters: {
          prompt: { default: '' },
          quality: { default: 'medium', enum: ['auto', 'low', 'medium'] },
          resolution: { default: '1k', enum: ['1k', '2k', '4k'] },
        },
        pricing: {
          units: [
            {
              lookup: {
                prices: { low_1k: 0.04, medium_1k: 0.06, medium_2k: 0.08 },
                pricingParams: ['quality', 'resolution'],
              },
              name: 'imageGeneration',
              strategy: 'lookup',
              unit: 'image',
            },
          ],
        },
        providerId: 'lobehub',
      },
    ]);

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: {
        prompt: 'a red apple',
        quality: 'auto',
        resolution: '4k',
      },
    });

    expect(mocks.chargeBeforeGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        generationParams: { prompt: 'a red apple', quality: 'medium', resolution: '1k' },
        model: 'grok-imagine-image-2.0',
      }),
    );
    expect(mocks.insertValues[0]).toMatchObject({
      config: { prompt: 'a red apple' },
    });
  });

  it('forwards validated sizing params to resolveBusinessImageModel', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'gpt-image-2.5-sunburst',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { prompt: 'a cat' },
    });
    expect(mocks.resolveBusinessImageModel.mock.calls.at(-1)?.[0]).not.toHaveProperty(
      'imageParams',
    );

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { prompt: 'a cat', size: ' auto ' },
    });
    expect(mocks.resolveBusinessImageModel).toHaveBeenLastCalledWith(
      expect.objectContaining({ imageParams: { size: 'auto' } }),
    );

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { aspectRatio: '16:9', prompt: 'a banner', resolution: '2K', size: '2048x1152' },
    });
    expect(mocks.resolveBusinessImageModel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        imageParams: { aspectRatio: '16:9', resolution: '2K', size: '2048x1152' },
      }),
    );

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { height: 1080, prompt: 'a wallpaper', width: 1920 },
    });
    expect(mocks.resolveBusinessImageModel).toHaveBeenLastCalledWith(
      expect.objectContaining({ imageParams: { height: 1080, width: 1920 } }),
    );
  });

  it('resolves hidden enabled catalog model cards for dynamically routed requests', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'hidden-routed-image-model',
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });
    mocks.getAiProviderModelList.mockResolvedValue([]);
    mocks.loadModels.mockResolvedValue([
      {
        enabled: true,
        id: 'hidden-routed-image-model',
        parameters: {
          imageUrls: { default: [], maxCount: 1 },
          prompt: { default: '' },
          quality: { default: 'low', enum: ['low', 'medium'] },
        },
        providerId: 'lobehub',
        type: 'image',
        visible: false,
      },
    ]);

    await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: {
        aspectRatio: '16:9',
        imageUrl: 'files/ref.png',
        prompt: 'a stylized cat',
      },
    });

    expect(mocks.asyncCreateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'hidden-routed-image-model',
        params: {
          imageUrls: ['files/ref.png'],
          prompt: 'a stylized cat',
        },
      }),
    );

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: {
          imageUrls: ['files/a.png', 'files/b.png'],
          prompt: 'merge two cats',
        },
      }),
    ).rejects.toThrow(
      /Too many reference images for hidden-routed-image-model: received 2, maximum supported is 1/,
    );
  });

  it('allows dynamically routed hidden models for visitors while keeping non-routed hidden selection forbidden', async () => {
    const createVisitorCaller = () =>
      imageRouter.createCaller({
        generationShareScope: { topicId: 'topic-1', type: 'image' },
        serverDB: mocks.serverDB as any,
        spendOrigin: {
          visitorShare: {
            agentId: 'agent-1',
            shareId: 'share-1',
            visitorUserId: 'user-1',
            workspaceId: null,
          },
        },
        userId: 'user-1',
      } as any);

    mocks.findTopicById.mockResolvedValue({
      id: 'topic-1',
      type: 'image',
      userId: 'user-1',
      workspaceId: null,
    });
    mocks.loadModels.mockResolvedValue([
      {
        enabled: true,
        id: 'hidden-routed-image-model',
        parameters: {
          prompt: { default: '' },
          quality: { default: 'low', enum: ['low', 'medium'] },
        },
        providerId: 'lobehub',
        type: 'image',
        visible: false,
      },
    ]);

    mocks.resolveBusinessImageModel.mockResolvedValue({
      model: 'hidden-routed-image-model',
      overrideParams: { quality: 'low' },
      provider: 'lobehub',
      requestedModelId: 'virtual-model',
    });

    const result = await createVisitorCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      params: { prompt: 'a sunny park' },
      provider: 'lobehub',
    });
    expect(result.data.batch).toMatchObject({
      model: 'hidden-routed-image-model',
      provider: 'lobehub',
    });

    // A user-hidden builtin model must still be blocked for dynamically routed visitor calls.
    mocks.getHiddenBuiltinModelsForUser.mockResolvedValue([
      { id: 'hidden-routed-image-model', providerId: 'lobehub' },
    ]);
    await expect(
      createVisitorCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        params: { prompt: 'a sunny park' },
        provider: 'lobehub',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Non-routed explicit selection of a hidden model remains forbidden for visitors.
    mocks.getHiddenBuiltinModelsForUser.mockResolvedValue([]);
    mocks.resolveBusinessImageModel.mockResolvedValue(undefined);
    await expect(
      createVisitorCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        model: 'hidden-routed-image-model',
        params: { prompt: 'a sunny park' },
        provider: 'lobehub',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('validates direct selection of hidden catalog models against their parameter schema without blocking them', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue(undefined);
    mocks.getAiProviderModelList.mockResolvedValue([]);
    mocks.loadModels.mockResolvedValue([
      {
        enabled: true,
        id: 'hidden-routed-image-model',
        parameters: {
          imageUrls: { default: [], maxCount: 1 },
          prompt: { default: '' },
          quality: { default: 'low', enum: ['low', 'medium'] },
        },
        providerId: 'lobehub',
        type: 'image',
        visible: false,
      },
    ]);

    const result = await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      model: 'hidden-routed-image-model',
      params: { prompt: 'a sunny park', quality: 'medium' },
      provider: 'lobehub',
    });

    expect(result.data.batch).toMatchObject({
      model: 'hidden-routed-image-model',
      provider: 'lobehub',
    });
    expect(mocks.chargeBeforeGenerate).toHaveBeenCalledOnce();
    expect(mocks.asyncCreateImage).toHaveBeenCalledOnce();

    // Hidden card schema still rejects undeclared params and excess reference images on direct calls.
    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        model: 'hidden-routed-image-model',
        params: { aspectRatio: '16:9', prompt: 'a sunny park' },
        provider: 'lobehub',
      }),
    ).rejects.toThrow(/Unsupported parameters for hidden-routed-image-model: aspectRatio/);

    await expect(
      createCaller().createImage({
        generationTopicId: 'topic-1',
        imageNum: 1,
        model: 'hidden-routed-image-model',
        params: { imageUrls: ['files/a.png', 'files/b.png'], prompt: 'merge two cats' },
        provider: 'lobehub',
      }),
    ).rejects.toThrow(
      /Too many reference images for hidden-routed-image-model: received 2, maximum supported is 1/,
    );
  });

  it('allows explicit direct selection of unlisted custom model ids for normal users', async () => {
    mocks.resolveBusinessImageModel.mockResolvedValue(undefined);
    mocks.getAiProviderModelList.mockResolvedValue([]);
    mocks.loadModels.mockResolvedValue([]);

    const result = await createCaller().createImage({
      generationTopicId: 'topic-1',
      imageNum: 1,
      model: 'custom-user-image-model',
      params: { prompt: 'a sunny park' },
      provider: 'lobehub',
    });

    expect(result.data.batch).toMatchObject({
      model: 'custom-user-image-model',
      provider: 'lobehub',
    });
    expect(mocks.chargeBeforeGenerate).toHaveBeenCalledOnce();
    expect(mocks.asyncCreateImage).toHaveBeenCalledOnce();
  });
});
