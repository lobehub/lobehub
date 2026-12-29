import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  automatic: vi.fn(),
  getAutoMemoryRuntime: vi.fn(),
  resolveRuntimeAgentConfig: vi.fn(),
  user: vi.fn(),
}));

vi.mock('../../auto/runtime', () => ({ getAutoMemoryRuntime: mocks.getAutoMemoryRuntime }));
vi.mock('@/server/services/memory/userMemory/extract', () => ({
  resolveRuntimeAgentConfig: mocks.resolveRuntimeAgentConfig,
}));
vi.mock('@/server/services/aiProviderAccess', () => ({
  getUserScopedAiProviderRuntimeState: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/database/repositories/aiInfra', () => ({
  AiInfraRepos: Object.assign(vi.fn(), {
    tryMatchingProviderFrom: vi.fn().mockResolvedValue('openai'),
  }),
}));

const { MemoryConsolidationService } = await import('../service');

const mergeDomains = (override?: { automatic?: boolean }) =>
  new MemoryConsolidationService({} as never, 'user-1', 'run-1', override).normalizeDomains({
    'a/x': 1,
    'a/y': 1,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.automatic.mockResolvedValue({ mapping: [] });
  mocks.user.mockResolvedValue({ mapping: [] });
  mocks.getAutoMemoryRuntime.mockResolvedValue({
    billing: { billingMode: 'platform' },
    model: 'locked-model',
    runtime: { generateObject: mocks.automatic },
  });
  mocks.resolveRuntimeAgentConfig.mockResolvedValue({ generateObject: mocks.user });
});

describe('who pays for a consolidation run', () => {
  it('uses the deployment model and budget for an automatic run', async () => {
    await mergeDomains({ automatic: true });

    const [payload, options] = mocks.automatic.mock.calls[0];
    expect(payload.model).toBe('locked-model');
    expect(options.metadata).toMatchObject({ billingMode: 'platform', trigger: 'memory' });
    expect(mocks.resolveRuntimeAgentConfig).not.toHaveBeenCalled();
  });

  it('keeps charging the user for any other run', async () => {
    await mergeDomains();

    expect(mocks.user.mock.calls[0][1].metadata).not.toHaveProperty('billingMode');
    expect(mocks.getAutoMemoryRuntime).not.toHaveBeenCalled();
  });
});
