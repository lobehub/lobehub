import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';

import { AgentService } from './index';

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/user', () => ({ UserModel: vi.fn() }));
vi.mock('@/database/models/resourcePermission', () => ({ ResourcePermissionModel: vi.fn() }));

const create = vi.fn();

describe('AgentService.createAgent execution target default', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({ id: 'agt_new', visibility: 'private' });
    vi.mocked(AgentModel).mockImplementation(function () {
      return { create } as any;
    });
  });

  const created = async (config?: Record<string, unknown>) => {
    await new AgentService({} as any, 'user-1').createAgent({ config: config as any });
    return create.mock.calls[0][0];
  };

  it('defaults a new agent to auto device selection', async () => {
    expect(await created({ title: 'New Agent' })).toMatchObject({
      agencyConfig: { executionTarget: 'auto' },
      title: 'New Agent',
    });
    expect(await created()).toMatchObject({ agencyConfig: { executionTarget: 'auto' } });
  });

  it('keeps the rest of the agency config', async () => {
    expect(await created({ agencyConfig: { enableGraphMode: true } })).toMatchObject({
      agencyConfig: { enableGraphMode: true, executionTarget: 'auto' },
    });
  });

  it.each([
    ['an explicit target', { agencyConfig: { executionTarget: 'sandbox' } }],
    ['a device binding', { agencyConfig: { boundDeviceId: 'dev-1' } }],
    ['a heterogeneous provider', { agencyConfig: { heterogeneousProvider: { type: 'codex' } } }],
    ['a heterogeneous model', { model: 'claude-code' }],
    ['a hidden copy', { virtual: true }],
  ])('keeps %s as given', async (_, config) => {
    expect((await created(config)).agencyConfig).toEqual(
      (config as { agencyConfig?: unknown }).agencyConfig,
    );
  });
});
