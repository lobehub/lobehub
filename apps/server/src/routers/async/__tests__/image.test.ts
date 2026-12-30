// @vitest-environment node
import {
  buildMappedBusinessModelFields,
  resolveBusinessModelMapping,
} from '@lobechat/business-model-runtime';
import { AsyncTaskStatus } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getProviderContentPolicyErrorMessage } from '@/business/server/getProviderContentPolicyErrorMessage';
import { chargeAfterGenerate } from '@/business/server/image-generation/chargeAfterGenerate';
import { AsyncTaskModel } from '@/database/models/asyncTask';
import { FileModel } from '@/database/models/file';
import { GenerationModel } from '@/database/models/generation';
import { GenerationBatchModel } from '@/database/models/generationBatch';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { GenerationService } from '@/server/services/generation';

import { imageRouter } from '../image';

// Constructor-based deps the route instantiates directly.
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('@/database/models/generation', () => ({ GenerationModel: vi.fn() }));
vi.mock('@/database/models/generationBatch', () => ({ GenerationBatchModel: vi.fn() }));
vi.mock('@/server/services/generation', () => ({ GenerationService: vi.fn() }));
vi.mock('@/server/modules/ModelRuntime', () => ({ initModelRuntimeFromDB: vi.fn() }));

// Business slots.
vi.mock('@/business/server/getProviderContentPolicyErrorMessage', () => ({
  getProviderContentPolicyErrorMessage: vi.fn(async () => undefined),
}));
vi.mock('@/business/server/image-generation/chargeAfterGenerate', () => ({
  chargeAfterGenerate: vi.fn(),
}));
vi.mock('@/business/server/image-generation/notifyImageCompleted', () => ({
  notifyImageCompleted: vi.fn(),
}));
vi.mock('@/business/server/trpc-middlewares/async', () => ({
  createImageBusinessMiddleware: async (opts: any) => opts.next({ ctx: opts.ctx }),
}));

// The failure-reconciliation path is gated on ENABLE_BUSINESS_FEATURES, which is
// false in the OSS default const package.
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...((await importOriginal()) as any),
  ENABLE_BUSINESS_FEATURES: true,
}));

vi.mock('@lobechat/business-model-runtime', async (importOriginal) => ({
  ...((await importOriginal()) as any),
  buildMappedBusinessModelFields: vi.fn(function () {
    return {};
  }),
  resolveBusinessModelMapping: vi.fn(),
}));

vi.mock('@/libs/trpc/async', async () => {
  const init = await vi.importActual<{ asyncTrpc: any }>('@/libs/trpc/async/init');
  const { asyncTrpc } = init;
  return {
    asyncAuthedProcedure: asyncTrpc.procedure,
    asyncRouter: asyncTrpc.router,
    createAsyncCallerFactory: asyncTrpc.createCallerFactory,
    publicProcedure: asyncTrpc.procedure,
  };
});

describe('imageRouter.createImage — model mapping failure reconciles billing', () => {
  const userId = 'user_test';
  let mockCtx: any;
  let asyncTaskModelMock: any;
  let generationBatchModelMock: any;
  let generationModelMock: any;
  let generationServiceMock: any;

  const createInput = (overrides = {}) => ({
    generationBatchId: 'batch-1',
    generationId: 'gen-1',
    generationTopicId: 'topic-1',
    model: 'some-model',
    params: { prompt: 'a beautiful sunset' },
    provider: 'test-provider',
    taskId: 'task-1',
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();

    asyncTaskModelMock = { findById: vi.fn(), update: vi.fn() };
    generationBatchModelMock = { findById: vi.fn() };
    generationModelMock = { createAssetAndFile: vi.fn() };
    generationServiceMock = {
      discardUploadedImages: vi.fn(),
      ensureTopicCover: vi.fn(),
      transformImageForGeneration: vi.fn(),
      uploadImageForGeneration: vi.fn(),
      uploadLayersForGeneration: vi.fn(),
    };

    vi.mocked(AsyncTaskModel).mockImplementation(function () {
      return asyncTaskModelMock;
    });
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return generationBatchModelMock;
    });
    vi.mocked(GenerationModel).mockImplementation(function () {
      return generationModelMock;
    });
    vi.mocked(GenerationService).mockImplementation(function () {
      return generationServiceMock;
    });
    vi.mocked(FileModel).mockImplementation(function () {
      return {} as any;
    });
    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({} as any);

    // The batch must exist so the route proceeds into the guarded section.
    generationBatchModelMock.findById.mockResolvedValue({ id: 'batch-1', createdAt: new Date() });

    mockCtx = { serverDB: {}, userId };
  });

  it('reconciles a visitor image if its batch was deleted, without using provider credentials', async () => {
    const visitorShare = {
      agentId: 'agent',
      shareId: 'share',
      visitorUserId: userId,
      workspaceId: null,
    };
    const precharge = { reservationKey: 'key' };
    asyncTaskModelMock.findById.mockResolvedValue({
      metadata: { precharge, spendOrigin: { visitorShare } },
    });
    generationBatchModelMock.findById.mockResolvedValue(undefined);
    const result = await imageRouter
      .createCaller(mockCtx)
      .createImage(createInput({ provider: 'lobehub' }));
    expect(result.success).toBe(false);
    expect(initModelRuntimeFromDB).not.toHaveBeenCalled();
    expect(chargeAfterGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        metadata: expect.objectContaining({ visitorShare }),
        prechargeResult: precharge,
        userId,
      }),
    );
  });

  it('marks the task Error and reconciles the precharge handle when model mapping throws', async () => {
    asyncTaskModelMock.findById.mockResolvedValue({
      metadata: { precharge: { reservationKey: 'brk-1' } },
    });
    // Regression: this rejection previously happened before the outer try, so the
    // mutation threw without marking the task Error or reconciling billing.
    vi.mocked(resolveBusinessModelMapping).mockRejectedValue(new Error('mapping failed'));

    const caller = imageRouter.createCaller(mockCtx);
    const result = await caller.createImage(createInput());

    // (c) resolves rather than throwing
    expect(result).toMatchObject({ success: false });

    // (a) task marked Error
    expect(asyncTaskModelMock.update).toHaveBeenCalledWith(
      'task-1',
      expect.objectContaining({ status: AsyncTaskStatus.Error }),
    );

    // (b) billing reconciled once with the loaded precharge handle
    expect(chargeAfterGenerate).toHaveBeenCalledTimes(1);
    expect(chargeAfterGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        prechargeResult: { reservationKey: 'brk-1' },
      }),
    );
  });

  it('stamps the task spend attribution onto the completion charge metadata', async () => {
    // The submitting request is long gone by the time this router charges, so
    // the attribution has to come off the task — otherwise a share visitor's
    // image spend is billed to the creator with no trace of its origin.
    asyncTaskModelMock.findById.mockResolvedValue({
      metadata: {
        precharge: { reservationKey: 'brk-1' },
        spendOrigin: {
          agentShare: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
          trigger: 'agent_share',
        },
      },
    });
    vi.mocked(resolveBusinessModelMapping).mockRejectedValue(new Error('mapping failed'));

    const caller = imageRouter.createCaller(mockCtx);
    await caller.createImage(createInput());

    expect(chargeAfterGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          agentShare: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
          trigger: 'agent_share',
        }),
      }),
    );
  });

  it('threads undefined prechargeResult when the task has no precharge handle', async () => {
    asyncTaskModelMock.findById.mockResolvedValue({ metadata: undefined });
    vi.mocked(resolveBusinessModelMapping).mockRejectedValue(new Error('mapping failed'));

    const caller = imageRouter.createCaller(mockCtx);
    const result = await caller.createImage(createInput());

    expect(result).toMatchObject({ success: false });
    expect(chargeAfterGenerate).toHaveBeenCalledTimes(1);
    expect(chargeAfterGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        isError: true,
        prechargeResult: undefined,
      }),
    );
  });

  it('passes the failed batch to the content-policy message so it is not counted twice', async () => {
    asyncTaskModelMock.findById.mockResolvedValue({ metadata: undefined });
    vi.mocked(resolveBusinessModelMapping).mockResolvedValue({
      requestedModelId: 'some-model',
      resolvedModelId: 'resolved-model',
    } as any);
    const error = new Error('blocked by the content safety policy');
    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      createImage: vi.fn().mockRejectedValue(error),
    } as any);

    const caller = imageRouter.createCaller(mockCtx);
    await caller.createImage(createInput());

    expect(getProviderContentPolicyErrorMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        error,
        generationBatchId: 'batch-1',
        model: 'resolved-model',
        trigger: 'image',
        userId,
      }),
    );
  });

  it('fills the topic cover from the thumbnail before marking the task Success', async () => {
    // Topics created by agent tools have no image page polling them, so the
    // server success path is the only place the cover can be set reliably.
    asyncTaskModelMock.findById.mockResolvedValue({ metadata: undefined });
    vi.mocked(resolveBusinessModelMapping).mockResolvedValue({
      requestedModelId: 'some-model',
      resolvedModelId: 'some-model',
    } as any);
    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      createImage: vi.fn().mockResolvedValue({
        height: 512,
        imageUrl: 'https://example.com/image.png',
        width: 512,
      }),
    } as any);
    generationServiceMock.transformImageForGeneration.mockResolvedValue({
      image: {
        extension: 'png',
        hash: 'hash',
        height: 512,
        mime: 'image/png',
        size: 1,
        width: 512,
      },
      thumbnailImage: {},
    });
    generationServiceMock.uploadImageForGeneration.mockResolvedValue({
      imageUrl: 'generations/image.png',
      thumbnailImageUrl: 'generations/image_512.webp',
    });

    const caller = imageRouter.createCaller(mockCtx);
    const result = await caller.createImage(createInput());

    expect(result).toMatchObject({ success: true });
    expect(generationServiceMock.ensureTopicCover).toHaveBeenCalledWith(
      'topic-1',
      'generations/image_512.webp',
    );
    const successCall = asyncTaskModelMock.update.mock.calls.findIndex(
      ([, value]: [string, { status: AsyncTaskStatus }]) =>
        value.status === AsyncTaskStatus.Success,
    );
    expect(generationServiceMock.ensureTopicCover.mock.invocationCallOrder[0]).toBeLessThan(
      asyncTaskModelMock.update.mock.invocationCallOrder[successCall],
    );
  });

  const mockLayeredRun = () => {
    asyncTaskModelMock.findById.mockResolvedValue({ metadata: undefined });
    vi.mocked(resolveBusinessModelMapping).mockResolvedValue({
      requestedModelId: 'some-model',
      resolvedModelId: 'some-model',
    } as any);
    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      createImage: vi.fn().mockResolvedValue({
        imageUrl: 'data:image/png;base64,AAAA',
        layers: [
          { imageUrl: 'data:image/jpeg;base64,AA' },
          { imageUrl: 'data:image/png;base64,BB' },
        ],
      }),
    } as any);
    const image = {
      extension: 'png',
      hash: 'hash',
      height: 4,
      mime: 'image/png',
      size: 1,
      width: 4,
    };
    generationServiceMock.uploadLayersForGeneration.mockResolvedValue({
      composite: { image, thumbnailImage: image },
      layers: [
        {
          image: { ...image, extension: 'jpg', hash: 'hash-0', mime: 'image/jpeg' },
          layer: { height: 4, thumbnailUrl: 'layer-0_thumb.webp', url: 'layer-0.jpg', width: 4 },
        },
        {
          image: { ...image, hash: 'hash-1' },
          layer: { height: 4, thumbnailUrl: 'layer-1_thumb.webp', url: 'layer-1.png', width: 4 },
        },
      ],
    });
    generationServiceMock.uploadImageForGeneration.mockResolvedValue({
      imageUrl: 'generations/composite.png',
      thumbnailImageUrl: 'generations/composite_thumb.webp',
    });
  };

  it('gives every layer its own file next to the composite', async () => {
    mockLayeredRun();

    const caller = imageRouter.createCaller(mockCtx);
    await caller.createImage(createInput({ params: { imageTask: 'layers', prompt: 'split' } }));

    const [, asset, file, source, layers] = generationModelMock.createAssetAndFile.mock.calls[0];
    expect(asset).not.toHaveProperty('layers');
    expect(file).toMatchObject({
      name: expect.stringMatching(/\.png$/),
      url: 'generations/composite.png',
    });
    expect(source).toBeUndefined();
    expect(layers).toEqual([
      {
        file: expect.objectContaining({
          fileHash: 'hash-0',
          fileType: 'image/jpeg',
          metadata: expect.objectContaining({ layerIndex: 0, path: 'layer-0.jpg' }),
          name: expect.stringMatching(/_layer-0\.jpg$/),
          url: 'layer-0.jpg',
        }),
        layer: { height: 4, thumbnailUrl: 'layer-0_thumb.webp', url: 'layer-0.jpg', width: 4 },
      },
      {
        file: expect.objectContaining({
          fileHash: 'hash-1',
          metadata: expect.objectContaining({ layerIndex: 1, path: 'layer-1.png' }),
          name: expect.stringMatching(/_layer-1\.png$/),
          url: 'layer-1.png',
        }),
        layer: { height: 4, thumbnailUrl: 'layer-1_thumb.webp', url: 'layer-1.png', width: 4 },
      },
    ]);
    expect(layers[0].file.metadata.generationId).toBe(file.metadata.generationId);
  });

  it('removes the stored layers and main image when the asset write fails', async () => {
    mockLayeredRun();
    generationModelMock.createAssetAndFile.mockRejectedValue(new Error('db down'));

    const caller = imageRouter.createCaller(mockCtx);
    const result = await caller.createImage(
      createInput({ params: { imageTask: 'layers', prompt: 'split' } }),
    );

    expect(result).toMatchObject({ success: false });
    expect(generationServiceMock.discardUploadedImages).toHaveBeenCalledWith([
      'layer-0.jpg',
      'layer-0_thumb.webp',
      'layer-1.png',
      'layer-1_thumb.webp',
      'generations/composite.png',
      'generations/composite_thumb.webp',
    ]);
  });

  it('prefers persisted task requestedModelId over model alias mapping at async settlement', async () => {
    asyncTaskModelMock.findById.mockResolvedValue({
      metadata: { requestedModelId: 'virtual-model' },
    });
    vi.mocked(resolveBusinessModelMapping).mockResolvedValue({
      requestedModelId: 'alias-model',
      resolvedModelId: 'target-model',
    });
    vi.mocked(buildMappedBusinessModelFields).mockImplementation(
      ({ provider, requestedModelId, resolvedModelId }) => ({
        modelId: resolvedModelId,
        providerId: provider,
        ...(requestedModelId ? { requestedModelId } : {}),
      }),
    );
    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      createImage: vi.fn().mockResolvedValue({
        imageUrl: 'https://example.com/out.png',
        modelUsage: { cost: 0.02 },
      }),
    } as any);
    generationServiceMock.transformImageForGeneration.mockResolvedValue({
      image: { extension: 'png', hash: 'h', height: 512, mime: 'image/png', size: 10, width: 512 },
      thumbnailImage: {
        extension: 'webp',
        hash: 'ht',
        height: 512,
        mime: 'image/webp',
        size: 5,
        width: 512,
      },
    });
    generationServiceMock.uploadImageForGeneration.mockResolvedValue({
      imageUrl: 'generations/out.png',
      thumbnailImageUrl: 'generations/out_thumb.webp',
    });

    const caller = imageRouter.createCaller(mockCtx);
    const result = await caller.createImage(
      createInput({
        model: 'alias-model',
        provider: 'lobehub',
        workspaceId: 'ws-1',
      }),
    );

    expect(result).toMatchObject({ success: true });
    expect(chargeAfterGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          modelId: 'target-model',
          providerId: 'lobehub',
          requestedModelId: 'virtual-model',
        }),
        workspaceId: 'ws-1',
      }),
    );
  });
});
