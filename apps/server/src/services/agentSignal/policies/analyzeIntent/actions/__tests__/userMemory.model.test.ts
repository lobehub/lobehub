// @vitest-environment node
import { MemoryIdentifier } from '@lobechat/builtin-tool-memory';
import type * as BusinessConst from '@lobechat/business-const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runMemoryActionAgent } from '../userMemory';

const mocks = vi.hoisted(() => ({
  createOperation: vi.fn(),
  generateToolsDetailed: vi.fn(),
  locked: undefined as { model: string; provider: string } | undefined,
}));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<typeof BusinessConst>()),
  get LOCKED_MEMORY_WRITER_MODEL() {
    return mocks.locked;
  },
}));

vi.mock('@/server/services/agentRuntime/AgentRuntimeService', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return { createOperation: mocks.createOperation };
  }),
}));

vi.mock('@/business/client/model-bank/loadModels', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/server/modules/Mecha', () => ({
  createServerAgentToolsEngine: vi.fn().mockReturnValue({
    generateToolsDetailed: mocks.generateToolsDetailed,
    getEnabledPluginManifests: vi.fn().mockReturnValue(new Map()),
  }),
}));

const agent = {
  chatConfig: { historyCount: 2, inputTemplate: 'Translate: {{text}}', searchMode: 'off' },
  model: 'claude-opus-5',
  params: { max_tokens: 100, temperature: 1.8 },
  provider: 'anthropic',
};

const run = (agentConfig: object = agent) =>
  runMemoryActionAgent(
    { agentId: 'agent-1', message: 'remember I prefer tabs' },
    {
      agentService: { getAgentConfig: vi.fn().mockResolvedValue(agentConfig) },
      db: {} as never,
      pluginModel: { query: vi.fn().mockResolvedValue([]) },
      userId: 'user-1',
      userModel: { getUserSettings: vi.fn().mockResolvedValue(undefined) },
    } as never,
    { marker: { kind: 'memory', sourceId: 'source-1' } },
  );

describe('runMemoryActionAgent model', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.locked = undefined;
    mocks.generateToolsDetailed.mockReturnValue({
      enabledToolIds: [MemoryIdentifier],
      tools: [{ function: { name: 'memory' }, type: 'function' }],
    });
  });

  it('runs on the locked model without the settings tuned for the chat model', async () => {
    const locked = { model: 'deepseek-flash', provider: 'lobehub' };
    mocks.locked = locked;

    await run();

    const params = mocks.createOperation.mock.calls[0][0];
    expect(params.modelRuntimeConfig).toEqual(locked);
    expect(params.agentConfig).toMatchObject({ ...locked, params: {} });
    expect(params.agentConfig.chatConfig).toEqual({ searchMode: 'off' });
    expect(mocks.generateToolsDetailed).toHaveBeenCalledWith(expect.objectContaining(locked));
  });

  it('writes on the locked model for an agent that has no runnable model of its own', async () => {
    mocks.locked = { model: 'deepseek-flash', provider: 'lobehub' };

    await expect(run({ chatConfig: {} })).resolves.toMatchObject({ status: 'applied' });
  });

  it('follows the agent, settings included, when no model is locked', async () => {
    await run();

    const params = mocks.createOperation.mock.calls[0][0];
    expect(params.modelRuntimeConfig).toEqual({ model: 'claude-opus-5', provider: 'anthropic' });
    expect(params.agentConfig).toMatchObject(agent);

    await expect(run({ chatConfig: {} })).resolves.toMatchObject({ status: 'failed' });
  });
});
