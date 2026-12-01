import { DEFAULT_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_MODEL } from '@lobechat/const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  snapshotAgentModel,
  snapshotAgentReasoning,
  takeNewTopicModel,
} from './snapshotAgentModel';

const agentMap: Record<string, any> = {};

vi.mock('@/store/agent', () => ({ getAgentStoreState: () => ({ agentMap }) }));

const userState = vi.hoisted(() => ({
  state: { defaultSettings: {}, settings: {} } as Record<string, any>,
}));
vi.mock('@/store/user', () => ({
  getUserStoreState: () => userState.state,
  useUserStore: { getState: () => userState.state },
}));

const aiInfra = vi.hoisted(() => ({
  state: {
    loaded: false,
    reasoningConfig: undefined as Record<string, string> | undefined,
    reasoningParams: false,
  },
}));

vi.mock('@/store/aiInfra', () => ({
  getAiInfraStoreState: () => ({ ...aiInfra.state, ensureModelReasoningConfig: () => {} }),
}));
vi.mock('@/store/aiInfra/slices/aiModel/selectors', () => ({
  aiModelSelectors: {
    isModelHasReasoningControls: () => (s: typeof aiInfra.state) => s.reasoningParams,
    isModelReasoningConfigLoaded: () => (s: typeof aiInfra.state) => s.loaded,
    modelReasoningConfig: () => (s: typeof aiInfra.state) => s.reasoningConfig,
  },
}));

const seedAgent = (id: string, config: Record<string, any>) => {
  agentMap[id] = config;
  return id;
};

describe('takeNewTopicModel', () => {
  const carried = { model: 'gemini-4-argon', provider: 'lobehub' };
  const storeWith = (agentId: string) => {
    const store = {
      pendingNewTopicModel: { agentId, ...carried } as { agentId: string } & typeof carried,
      setPendingNewTopicModel: vi.fn(),
    };
    return store;
  };

  it('pins the model a blank conversation carried over, and consumes it', () => {
    const id = seedAgent('carry', { model: 'gpt-5.5', provider: 'openai' });
    const store = storeWith(id);

    // `pending` lets a send whose topic rolls back put the carried model back.
    expect(takeNewTopicModel(store, id, true)).toEqual({
      carried,
      pending: { agentId: id, ...carried },
      snapshot: carried,
    });
    expect(store.setPendingNewTopicModel).toHaveBeenCalledWith();
  });

  it("pins the agent's model when the carried one belongs to another agent", () => {
    const id = seedAgent('carry-other', { model: 'gpt-5.5', provider: 'openai' });

    expect(takeNewTopicModel(storeWith('another'), id, true)).toEqual({
      snapshot: { model: 'gpt-5.5', provider: 'openai' },
    });
  });

  it('leaves the carried model alone when the send creates no topic', () => {
    const store = storeWith('carry');

    expect(takeNewTopicModel(store, 'carry', false)).toEqual({});
    expect(store.setPendingNewTopicModel).not.toHaveBeenCalled();
  });
});

describe('snapshotAgentModel', () => {
  it('returns nothing without an agent', () => {
    expect(snapshotAgentModel()).toEqual({});
    expect(snapshotAgentModel(null)).toEqual({});
  });

  it('snapshots the pinned model/provider of a regular agent', () => {
    const id = seedAgent('regular', { model: 'gpt-5.5', provider: 'openai' });

    expect(snapshotAgentModel(id)).toEqual({ model: 'gpt-5.5', provider: 'openai' });
  });

  it('snapshots the administrator main model when a regular agent pinned nothing', () => {
    userState.state = {
      defaultSettings: {
        defaultAgent: { config: { model: 'deepseek-flash-latest', provider: 'tellhow' } },
      },
      settings: {},
    };
    const id = seedAgent('regular-admin-default', {});

    try {
      // CUST-011-F: a conversation that follows the deployment default must pin
      // the administrator's main model, not the built-in provider.
      expect(snapshotAgentModel(id)).toEqual({
        model: 'deepseek-flash-latest',
        provider: 'tellhow',
      });
    } finally {
      userState.state = { defaultSettings: {}, settings: {} };
    }
  });

  it('snapshots the platform defaults when a regular agent pinned nothing', () => {
    const id = seedAgent('regular-blank', {});

    // the effective model IS the default here, and the topic must keep it even
    // after the agent default later changes
    expect(snapshotAgentModel(id)).toEqual({ model: DEFAULT_MODEL, provider: DEFAULT_PROVIDER });
  });

  it('snapshots the CLI default selection for a heterogeneous agent', () => {
    const id = seedAgent('hetero', {
      agencyConfig: { heterogeneousProvider: { command: 'claude', type: 'claude-code' } },
    });

    expect(snapshotAgentModel(id)).toEqual({ model: 'default', provider: 'claude-code' });
  });

  it('ignores a stale agent model when the agent is heterogeneous', () => {
    const id = seedAgent('hetero-with-model', {
      agencyConfig: { heterogeneousProvider: { type: 'codex' } },
      model: DEFAULT_MODEL,
      provider: DEFAULT_PROVIDER,
    });

    expect(snapshotAgentModel(id)).toEqual({ model: 'default', provider: 'codex' });
  });

  it('snapshots the persisted heterogeneous selector instead of legacy native args', () => {
    const id = seedAgent('cursor-with-model-arg', {
      agencyConfig: {
        heterogeneousProvider: {
          args: ['--model', 'composer-2'],
          model: 'stale-model',
          type: 'cursor',
        },
      },
    });

    expect(snapshotAgentModel(id)).toEqual({ model: 'stale-model', provider: 'cursor' });
  });

  it('snapshots a heterogeneous API binding', () => {
    const id = seedAgent('cursor-api', {
      agencyConfig: {
        heterogeneousProvider: {
          apiConfig: { model: 'claude-sonnet-4-6', providerId: 'anthropic' },
          authMode: 'api',
          type: 'cursor',
        },
      },
    });

    expect(snapshotAgentModel(id)).toEqual({
      model: 'claude-sonnet-4-6',
      provider: 'anthropic',
    });
  });

  it('keeps a server-default API model Agent-scoped', () => {
    const id = seedAgent('claude-server-default', {
      agencyConfig: {
        heterogeneousProvider: {
          apiConfig: { model: 'claude-sonnet-4-6', source: 'server-default' },
          authMode: 'api',
          type: 'claude-code',
        },
      },
    });

    expect(snapshotAgentModel(id)).toEqual({ provider: 'claude-code' });
  });

  it('pins nothing when a heterogeneous config carries no type', () => {
    const id = seedAgent('hetero-untyped', {
      agencyConfig: { heterogeneousProvider: { command: 'claude' } },
      provider: DEFAULT_PROVIDER,
    });

    expect(snapshotAgentModel(id)).toEqual({});
  });
});

describe('snapshotAgentReasoning', () => {
  const modelSnapshot = { model: 'gpt-5.5', provider: 'openai' };

  beforeEach(() => {
    aiInfra.state = { loaded: false, reasoningConfig: undefined, reasoningParams: false };
  });

  it('returns nothing without an agent', async () => {
    expect(await snapshotAgentReasoning(undefined, modelSnapshot)).toBeUndefined();
  });

  it("pins a heterogeneous agent's effort, and nothing when it has none", async () => {
    const withEffort = seedAgent('hetero-effort', {
      agencyConfig: { heterogeneousProvider: { effort: 'high', type: 'claude-code' } },
    });
    const without = seedAgent('hetero-plain', {
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
    });

    expect(await snapshotAgentReasoning(withEffort, {})).toEqual({ heteroEffort: 'high' });
    expect(await snapshotAgentReasoning(without, {})).toBeUndefined();
  });

  it("pins a Codex agent's explicit speed only", async () => {
    const fast = seedAgent('codex-fast', {
      agencyConfig: {
        heterogeneousProvider: { args: ['-c', 'service_tier="fast"'], type: 'codex' },
      },
    });
    const standard = seedAgent('codex-standard', {
      agencyConfig: { heterogeneousProvider: { speed: 'default', type: 'codex' } },
    });
    const unset = seedAgent('codex-unset', {
      agencyConfig: { heterogeneousProvider: { type: 'codex' } },
    });

    expect(await snapshotAgentReasoning(fast, {})).toEqual({ heteroSpeed: 'fast' });
    expect(await snapshotAgentReasoning(standard, {})).toEqual({ heteroSpeed: 'default' });
    // No Agent speed means no CLI flag, so the CLI's own config decides; a
    // Standard pin here would claim a choice that never reaches the CLI.
    expect(await snapshotAgentReasoning(unset, {})).toBeUndefined();
  });

  it('skips models without reasoning extend params', async () => {
    const id = seedAgent('plain', { model: 'gpt-4o', provider: 'openai' });

    expect(await snapshotAgentReasoning(id, modelSnapshot)).toBeUndefined();
  });

  it('pins the loaded user-level config, an empty object when nothing is saved', async () => {
    const id = seedAgent('reasoning', { model: 'gpt-5.5', provider: 'openai' });
    aiInfra.state = {
      loaded: true,
      reasoningConfig: { reasoningEffort: 'high' },
      reasoningParams: true,
    };
    expect(await snapshotAgentReasoning(id, modelSnapshot)).toEqual({
      reasoningConfig: { reasoningEffort: 'high' },
    });

    aiInfra.state = { loaded: true, reasoningConfig: undefined, reasoningParams: true };
    expect(await snapshotAgentReasoning(id, modelSnapshot)).toEqual({ reasoningConfig: {} });
  });

  it('retains fallback when the user-level config could not be loaded', async () => {
    const id = seedAgent('loading', { model: 'gpt-5.5', provider: 'openai' });
    aiInfra.state = { loaded: false, reasoningConfig: undefined, reasoningParams: true };

    expect(await snapshotAgentReasoning(id, modelSnapshot)).toBeUndefined();
  });
});
