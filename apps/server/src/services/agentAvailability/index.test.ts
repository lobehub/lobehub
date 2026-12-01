import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentAvailabilityService } from './index';

const mocks = vi.hoisted(() => ({
  deviceByAgent: {} as Record<string, string>,
  online: [] as { deviceId: string; online: boolean }[],
  /** Agents bound to the account pool `pool-1`. */
  pooled: [] as string[],
  poolStatus: undefined as unknown,
  poolStatusCalls: [] as unknown[],
  /** Agents bound to the device pool `dpool-1` (Codex), or to both pools (Claude Code). */
  devicePooled: [] as string[],
  bothPooled: [] as string[],
  devicePoolStatus: undefined as unknown,
  quota: {} as Record<string, { resetsAt?: number; status: string }>,
  quotaCalls: [] as { agentId: string; deviceId?: string; provider?: string }[],
  /** Agents that run Claude Code through bound accounts. */
  routed: [] as string[],
  visible: [] as string[],
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    queryAgencyRoutingByIds = async (ids: string[]) =>
      ids
        .filter((id) => mocks.visible.includes(id))
        .map((id) => ({
          agencyConfig: mocks.bothPooled.includes(id)
            ? {
                accountPoolId: 'pool-1',
                devicePoolId: 'dpool-1',
                heterogeneousProvider: { type: 'claude-code' },
              }
            : mocks.devicePooled.includes(id)
              ? { devicePoolId: 'dpool-1', heterogeneousProvider: { type: 'codex' } }
              : mocks.pooled.includes(id)
                ? { accountPoolId: 'pool-1', heterogeneousProvider: { type: 'claude-code' } }
                : mocks.routed.includes(id)
                  ? { heterogeneousProvider: { type: 'claude-code' } }
                  : id === 'own-login'
                    ? {
                        heterogeneousProvider: {
                          env: { ANTHROPIC_API_KEY: 'sk' },
                          type: 'claude-code',
                        },
                      }
                    : null,
          id,
        }));
  },
}));
vi.mock('@/database/models/device', () => ({ DeviceModel: class {} }));
vi.mock('@/server/services/agentQuota/resolveDeviceRowId', () => ({
  resolveDeviceRowId: async (_model: unknown, _ws: unknown, deviceId: string) => `row-${deviceId}`,
}));
vi.mock('@/server/routers/lambda/deviceBoundAgents', () => ({
  loadAgentDeviceBindings: async ({ agentIds }: { agentIds: string[] }) =>
    Object.fromEntries(
      agentIds.flatMap((id) => (mocks.deviceByAgent[id] ? [[id, mocks.deviceByAgent[id]]] : [])),
    ),
}));
vi.mock('@/server/services/agentQuota', () => ({
  AgentQuotaService: class {
    resolveAgentAvailability = async (
      agentId: string,
      options: { deviceId?: string; provider?: string },
    ) => {
      mocks.quotaCalls.push({ agentId, deviceId: options.deviceId, provider: options.provider });
      return mocks.quota[agentId] ?? { accountIds: [], status: 'untracked' };
    };
  },
}));
const poolFeatures = vi.hoisted(() => ({ enabled: true, fail: false }));
vi.mock('@/server/services/agentQuota/poolFeatures', () => ({
  getAccountPoolFeatures: async () => {
    if (poolFeatures.fail) throw new Error('config down');
    return { enabled: poolFeatures.enabled, reorder: false };
  },
}));
vi.mock('@/server/services/agentQuota/accountPool', () => ({
  AgentAccountPoolService: class {
    getStatus = async (_poolId: string, options: unknown) => {
      mocks.poolStatusCalls.push(options);
      if (mocks.poolStatus instanceof Error) throw mocks.poolStatus;
      return mocks.poolStatus;
    };
  },
}));
vi.mock('@/server/services/agentDevicePool', () => ({
  AgentDevicePoolService: class {
    getStatus = async () => mocks.devicePoolStatus;
  },
}));
vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getScopedOnlineDevices: async () => mocks.online,
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: {
    isAvailable: async () => Object.keys(mocks.managedPhases).length > 0,
    listStates: async () => mocks.managedPhases,
  },
}));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    agentAvailability: {
      readDevices: async (_pool: string, ids: string[]) => ids.map(() => undefined),
      readQuotas: async (_user: string, _pool: string, keys: unknown[]) =>
        keys.map(() => undefined),
      rememberDevices: async () => {},
      rememberQuotas: async () => {},
    },
  },
}));

const jobCounts: { agentId: string; value: number }[] = [];
const db = {
  select: () => ({
    from: () => ({
      innerJoin: () => ({ where: () => ({ groupBy: async () => jobCounts }) }),
    }),
  }),
} as never;

const now = 1_000_000;
const service = () => new AgentAvailabilityService(db, 'user-1');

beforeEach(() => {
  mocks.deviceByAgent = {};
  mocks.online = [];
  mocks.pooled = [];
  poolFeatures.enabled = true;
  mocks.poolStatus = undefined;
  mocks.poolStatusCalls = [];
  mocks.devicePooled = [];
  mocks.bothPooled = [];
  mocks.devicePoolStatus = undefined;
  mocks.managedPhases = {};
  mocks.quota = {};
  mocks.quotaCalls = [];
  mocks.routed = [];
  mocks.visible = [];
  jobCounts.length = 0;
});

describe('AgentAvailabilityService', () => {
  it('answers only for agents the caller can see', async () => {
    mocks.visible = ['mine'];
    mocks.routed = ['mine', 'someone-elses'];
    mocks.deviceByAgent = { 'mine': 'd1', 'someone-elses': 'd2' };
    mocks.online = [{ deviceId: 'd1', online: true }];
    jobCounts.push({ agentId: 'mine', value: 1 });

    const result = await service().getAvailability(['mine', 'someone-elses'], now);

    expect(Object.keys(result)).toEqual(['mine']);
    expect(result.mine).toMatchObject({ activeJobs: 1, dispatchable: true, status: 'working' });
    expect(mocks.quotaCalls.map((call) => call.agentId)).toEqual(['mine']);
  });

  it('judges quota on the device row the agent runs on', async () => {
    mocks.visible = ['a1'];
    mocks.routed = ['a1'];
    mocks.deviceByAgent = { a1: 'd1' };
    mocks.online = [{ deviceId: 'd1', online: true }];
    mocks.quota = { a1: { resetsAt: now + 60_000, status: 'exhausted' } };

    const result = await service().getAvailability(['a1'], now);

    expect(mocks.quotaCalls).toEqual([
      { agentId: 'a1', deviceId: 'row-d1', provider: 'claude-code' },
    ]);
    expect(result.a1).toMatchObject({
      dispatchable: false,
      resetsAt: now + 60_000,
      status: 'offDuty',
    });
  });

  it('never judges an agent whose runs skip bound accounts', async () => {
    mocks.visible = ['own-login', 'native'];
    mocks.quota = {
      'native': { status: 'exhausted' },
      'own-login': { status: 'exhausted' },
    };

    const result = await service().getAvailability(['own-login', 'native'], now);

    expect(mocks.quotaCalls).toEqual([]);
    expect(result['own-login']).toMatchObject({ dispatchable: true, status: 'online' });
    expect(result.native).toMatchObject({ dispatchable: true, status: 'online' });
  });

  it('never judges a Claude Code agent that runs in the Cloud Sandbox', async () => {
    mocks.visible = ['sandbox'];
    mocks.routed = ['sandbox'];
    mocks.quota = { sandbox: { status: 'exhausted' } };

    const result = await service().getAvailability(['sandbox'], now);

    expect(mocks.quotaCalls).toEqual([]);
    expect(result.sandbox).toMatchObject({ dispatchable: true, status: 'online' });
  });

  it('keeps an agent with untracked quota on duty', async () => {
    mocks.visible = ['a1'];
    mocks.routed = ['a1'];

    const result = await service().getAvailability(['a1'], now);

    expect(result.a1).toMatchObject({ dispatchable: true, status: 'online' });
  });

  it('reads an agent whose device is not connected as offline and not dispatchable', async () => {
    mocks.visible = ['a1'];
    mocks.deviceByAgent = { a1: 'd1' };

    const result = await service().getAvailability(['a1'], now);

    expect(result.a1).toMatchObject({ dispatchable: false, status: 'offline' });
  });

  it('judges a pool-bound agent by its pool, not by the device it was bound to before', async () => {
    mocks.visible = ['pooled'];
    mocks.pooled = ['pooled'];
    // the stale binding is offline: it must not bench the agent
    mocks.deviceByAgent = { pooled: 'old-device' };
    mocks.poolStatus = { accounts: [], next: { accountId: 'acc-1', deviceId: 'pool-box' } };

    const result = await service().getAvailability(['pooled'], now);

    expect(result.pooled).toMatchObject({ dispatchable: true, status: 'idle' });
    expect(mocks.quotaCalls).toEqual([]);
  });

  it('ignores a pool binding where account pools are closed', async () => {
    mocks.visible = ['pooled'];
    mocks.pooled = ['pooled'];
    mocks.deviceByAgent = { pooled: 'old-device' };
    mocks.poolStatus = { accounts: [], next: { accountId: 'acc-1', deviceId: 'pool-box' } };
    poolFeatures.enabled = false;

    const result = await service().getAvailability(['pooled'], now);

    // Judged by its own device binding, which is not online: not by the pool.
    expect(result.pooled).not.toMatchObject({ dispatchable: true, status: 'idle' });
  });

  it('falls back to the device binding when the pool flag cannot be read', async () => {
    mocks.visible = ['pooled'];
    mocks.pooled = ['pooled'];
    mocks.deviceByAgent = { pooled: 'old-device' };
    mocks.poolStatus = { accounts: [], next: { accountId: 'acc-1', deviceId: 'pool-box' } };
    poolFeatures.fail = true;

    const result = await service().getAvailability(['pooled'], now);

    expect(result.pooled).not.toMatchObject({ dispatchable: true, status: 'idle' });
    poolFeatures.fail = false;
  });

  it('reads a pool with every account spent as off duty until the first reset', async () => {
    mocks.visible = ['pooled'];
    mocks.pooled = ['pooled'];
    mocks.poolStatus = { accounts: [], resetsAt: now + 60_000 };

    const result = await service().getAvailability(['pooled'], now);

    expect(result.pooled).toMatchObject({
      dispatchable: false,
      resetsAt: now + 60_000,
      status: 'offDuty',
    });
  });

  it('reads a pool with no device online, or one it cannot read, as offline', async () => {
    mocks.visible = ['pooled'];
    mocks.pooled = ['pooled'];
    mocks.poolStatus = { accounts: [] };
    expect((await service().getAvailability(['pooled'], now)).pooled).toMatchObject({
      dispatchable: false,
      status: 'offline',
    });

    mocks.poolStatus = new Error('db down');
    expect((await service().getAvailability(['pooled'], now)).pooled).toMatchObject({
      status: 'offline',
    });
  });

  it('judges a device-pool-bound agent by its pool’s online devices', async () => {
    mocks.visible = ['dp'];
    mocks.devicePooled = ['dp'];
    mocks.deviceByAgent = { dp: 'old-device' };
    mocks.devicePoolStatus = {
      devices: [
        { deviceId: 'box-a', rank: 0 },
        { deviceId: 'box-off', skipReason: 'offline' },
      ],
      next: 'box-a',
    };
    expect((await service().getAvailability(['dp'], now)).dp).toMatchObject({
      dispatchable: true,
      status: 'idle',
    });

    mocks.devicePoolStatus = { devices: [{ deviceId: 'box-off', skipReason: 'offline' }] };
    expect((await service().getAvailability(['dp'], now)).dp).toMatchObject({
      status: 'offline',
    });
  });

  it('reads a device pool whose only device is a sleeping managed one as sleeping', async () => {
    mocks.visible = ['dp'];
    mocks.devicePooled = ['dp'];
    mocks.devicePoolStatus = {
      devices: [
        { deviceId: 'box-off', skipReason: 'offline' },
        { deviceId: 'cloud-box', skipReason: 'offline' },
      ],
    };
    mocks.managedPhases = { 'cloud-box': 'suspended' };

    expect((await service().getAvailability(['dp'], now)).dp).toMatchObject({
      dispatchable: true,
      status: 'sleeping',
    });
  });

  it('judges an agent bound to both pools by the accounts on the pool devices', async () => {
    mocks.visible = ['both'];
    mocks.bothPooled = ['both'];
    mocks.devicePoolStatus = { devices: [{ deviceId: 'box-a', rank: 0 }], next: 'box-a' };
    mocks.poolStatus = { accounts: [], next: { accountId: 'acc-1', deviceId: 'box-a' } };

    expect((await service().getAvailability(['both'], now)).both).toMatchObject({
      status: 'idle',
    });
    expect(mocks.poolStatusCalls).toEqual([{ allowedDeviceIds: ['box-a'], now }]);

    // No pool device online: offline without asking the account pool.
    mocks.poolStatusCalls = [];
    mocks.devicePoolStatus = { devices: [] };
    expect((await service().getAvailability(['both'], now)).both).toMatchObject({
      status: 'offline',
    });
    expect(mocks.poolStatusCalls).toEqual([]);
  });
});
