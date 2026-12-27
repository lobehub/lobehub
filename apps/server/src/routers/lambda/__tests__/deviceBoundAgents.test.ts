// @vitest-environment node
import type { AgentDeviceOverride, LobeAgentAgencyConfig } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceBindingCandidate } from '@/database/models/agent';

import { selectAgentDeviceBindings, selectEffectivelyBoundAgents } from '../deviceBoundAgents';

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/workspaceUserSettings', () => ({ WorkspaceUserSettingsModel: vi.fn() }));
vi.mock('@/server/services/resourcePermission', () => ({ isResourceAuthorOrAdmin: vi.fn() }));

const candidate = (
  id: string,
  agencyConfig: LobeAgentAgencyConfig | null,
  extra: Partial<DeviceBindingCandidate> = {},
): DeviceBindingCandidate => ({
  agencyConfig,
  avatar: null,
  backgroundColor: null,
  id,
  name: null,
  title: id,
  userId: 'owner',
  visibility: 'public',
  workspaceId: 'ws',
  ...extra,
});

const select = (
  candidates: DeviceBindingCandidate[],
  deviceId: string,
  overrides: Record<string, AgentDeviceOverride> = {},
  canManage: string[] = [],
) =>
  selectEffectivelyBoundAgents(candidates, {
    canManage: new Set(canManage),
    deviceId,
    overrides,
  }).map((agent) => agent.id);

const onA: LobeAgentAgencyConfig = { boundDeviceId: 'device-a', executionTarget: 'device' };

describe('selectEffectivelyBoundAgents', () => {
  it('keeps a stored binding the caller has not overridden', () => {
    expect(select([candidate('agent', onA)], 'device-a')).toEqual(['agent']);
  });

  it('moves a private agent its owner overrode to another device off the stored one', () => {
    const agents = [candidate('agent', onA, { visibility: 'private' })];
    const overrides = { agent: { boundDeviceId: 'device-b', executionTarget: 'device' as const } };

    expect(select(agents, 'device-a', overrides)).toEqual([]);
    expect(select(agents, 'device-b', overrides)).toEqual(['agent']);
  });

  it('drops a private agent its owner moved to the sandbox', () => {
    expect(
      select([candidate('agent', onA, { visibility: 'private' })], 'device-a', {
        agent: { executionTarget: 'sandbox' },
      }),
    ).toEqual([]);
  });

  // A public Workspace Agent has ONE target: presence must not differ by who
  // is looking, whatever the caller's role or stale personal pick.
  it('ignores personal overrides on a public Workspace Agent, for members and managers', () => {
    const overrides = { agent: { boundDeviceId: 'device-b', executionTarget: 'device' as const } };

    for (const policy of ['member', 'fixed'] as const) {
      const agent = candidate('agent', { ...onA, executionTargetSelectionPolicy: policy });
      expect(select([agent], 'device-a', overrides)).toEqual(['agent']);
      expect(select([agent], 'device-b', overrides)).toEqual([]);
      expect(select([agent], 'device-b', overrides, ['agent'])).toEqual([]);
    }
  });

  it('keeps a personal local pick and returns display fields only', () => {
    const [agent] = selectEffectivelyBoundAgents(
      [
        candidate(
          'agent',
          { boundDeviceId: 'device-a', executionTarget: 'local' },
          { workspaceId: null },
        ),
      ],
      { canManage: new Set(), deviceId: 'device-a', overrides: {} },
    );

    expect(agent).toEqual({
      avatar: null,
      backgroundColor: null,
      id: 'agent',
      name: null,
      title: 'agent',
      visibility: 'public',
    });
  });
});

describe('selectAgentDeviceBindings', () => {
  const bind = (
    candidates: DeviceBindingCandidate[],
    overrides: Record<string, AgentDeviceOverride> = {},
    canManage: string[] = [],
  ) => selectAgentDeviceBindings(candidates, { canManage: new Set(canManage), overrides });

  it('maps each agent to the device its stored config routes to', () => {
    expect(
      bind([
        candidate('device-agent', onA),
        candidate('local-agent', { boundDeviceId: 'device-b', executionTarget: 'local' }),
      ]),
    ).toEqual({ 'device-agent': 'device-a', 'local-agent': 'device-b' });
  });

  it('leaves out an agent whose stale binding the execution target does not use', () => {
    // A binding lingers after switching to the sandbox / none; `auto` treats it as stale.
    expect(
      bind([
        candidate('sandbox', { boundDeviceId: 'device-a', executionTarget: 'sandbox' }),
        candidate('none', { boundDeviceId: 'device-a', executionTarget: 'none' }),
        candidate('auto', { boundDeviceId: 'device-a', executionTarget: 'auto' }),
        candidate('unbound', null),
      ]),
    ).toEqual({});
  });

  it("applies a private agent owner's own override over the stored binding", () => {
    const agents = [
      candidate('moved', onA, { visibility: 'private' }),
      candidate('to-sandbox', onA, { visibility: 'private' }),
    ];

    expect(
      bind(agents, {
        'moved': { boundDeviceId: 'device-b', executionTarget: 'device' },
        'to-sandbox': { executionTarget: 'sandbox' },
      }),
    ).toEqual({ moved: 'device-b' });
  });

  it('ignores personal overrides on a public Workspace Agent, for members and managers', () => {
    const shared = candidate('shared', onA);
    const overrides = { shared: { boundDeviceId: 'device-b', executionTarget: 'device' as const } };

    expect(bind([shared], overrides)).toEqual({ shared: 'device-a' });
    expect(bind([shared], overrides, ['shared'])).toEqual({ shared: 'device-a' });
  });
});
