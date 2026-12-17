import { beforeEach, describe, expect, it, vi } from 'vitest';

import { imageRouter } from './index';

const mocks = vi.hoisted(() => ({
  asyncCreateImage: vi.fn(),
  chargeBeforeGenerate: vi.fn(),
  getAiProviderModelList: vi.fn(),
  getAiProviderRuntimeState: vi.fn(),
  insertValues: [] as unknown[],
  isLobeHubModelAvailable: vi.fn(),
  resolveBusinessImageModel: vi.fn(),
  resolveBusinessModelMapping: vi.fn(),
  serverDB: { transaction: vi.fn() },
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
    findById = vi.fn().mockResolvedValue({ id: 'topic-1', userId: 'user-1' });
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

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  isLobeHubModelAvailable: (...args: unknown[]) => mocks.isLobeHubModelAvailable(...args),
  loadModels: vi.fn().mockResolvedValue([]),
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
});
