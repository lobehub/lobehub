// @vitest-environment node
import { AsyncTaskStatus } from '@lobechat/types';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { videoWebhook } from '../video';

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  findBatch: vi.fn(),
  findGeneration: vi.fn(),
  findTask: vi.fn(),
  init: vi.fn(),
  parse: vi.fn(),
  settle: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@lobechat/model-runtime', () => ({
  ModelRuntime: { initializeWithProvider: () => ({ handleCreateVideoWebhook: mocks.parse }) },
}));
vi.mock('@lobechat/business-model-runtime', () => ({
  buildMappedBusinessModelFields: () => ({ modelId: 'model' }),
  resolveBusinessModelMapping: async () => ({ resolvedModelId: 'model' }),
}));
vi.mock('@/database/models/asyncTask', () => ({
  AsyncTaskModel: class {
    static claimVideoCompletion = mocks.claim;
    static findByInferenceId = mocks.findTask;
    update = mocks.update;
  },
}));
vi.mock('@/database/models/generation', () => ({
  GenerationModel: class {
    findByAsyncTaskId = mocks.findGeneration;
  },
}));
vi.mock('@/database/server', () => ({
  getServerDB: async () => ({ query: { generationBatches: { findFirst: mocks.findBatch } } }),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({ initModelRuntimeFromDB: mocks.init }));
vi.mock('@/server/services/generation', () => ({ GenerationService: vi.fn() }));
vi.mock('@/server/services/generation/video', () => ({ VideoGenerationService: vi.fn() }));
vi.mock('@/business/server/video-generation/chargeAfterGenerate', () => ({
  chargeAfterGenerate: mocks.settle,
}));

describe('visitor video callback', () => {
  const app = new Hono().post('/video/:provider', videoWebhook);
  const callback = () =>
    app.request('/video/lobehub?token=test-token', { body: '{}', method: 'POST' });
  const owner = { userId: 'visitor', workspaceId: 'ws' };
  const visitorShare = {
    agentId: 'agent',
    shareId: 'share',
    visitorUserId: 'visitor',
    workspaceId: 'ws',
  };
  const precharge = { budgetId: 'budget', spendLogId: 'log' };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findTask.mockResolvedValue({
      ...owner,
      id: 'task',
      metadata: { precharge, spendOrigin: { visitorShare }, webhookToken: 'test-token' },
      status: AsyncTaskStatus.Processing,
    });
    mocks.findGeneration.mockResolvedValue({ ...owner, generationBatchId: 'batch', id: 'gen' });
    mocks.findBatch.mockResolvedValue({ ...owner, model: 'model', provider: 'lobehub' });
    mocks.parse.mockResolvedValue({ error: 'failed', inferenceId: 'id', status: 'error' });
  });

  it('refunds only the winner of simultaneous error callbacks', async () => {
    mocks.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const results = await Promise.all([callback(), callback()]);
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledWith(
      expect.objectContaining({
        ...owner,
        isError: true,
        metadata: expect.objectContaining({ visitorShare }),
        prechargeResult: precharge,
      }),
    );
  });

  it('never uses personal credentials or refunds an unclaimed task on polling failure', async () => {
    mocks.parse.mockResolvedValue({ inferenceId: 'id', status: 'completed' });
    mocks.init.mockRejectedValueOnce(new Error('poll unavailable'));
    expect((await callback()).status).toBe(500);
    await expect(mocks.init.mock.calls[0][4]()).resolves.toBeUndefined();
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it('refuses a mismatched batch before claiming or refunding', async () => {
    mocks.findBatch.mockResolvedValue({ ...owner, model: 'model', provider: 'custom' });
    expect((await callback()).status).toBe(403);
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });
});
