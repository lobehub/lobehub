import { describe, expect, it } from 'vitest';

import { resolveMemberOwnDevice } from './AgentDeviceGroups';

const agent = {
  agencyConfig: {
    boundDeviceId: 'shared-device',
    executionTarget: 'device',
    executionTargetSelectionPolicy: 'fixed',
    heterogeneousProvider: { type: 'claude-code' },
  },
  visibility: 'public',
  workspaceId: 'ws-1',
} as Parameters<typeof resolveMemberOwnDevice>[0];
const override = { boundDeviceId: 'my-device', executionTarget: 'device' as const };

describe('resolveMemberOwnDevice', () => {
  // A public Workspace Agent has one shared device: a manager's own pick no
  // longer wins over it, matching how the run resolves the target.
  it('keeps a manager on the shared device of a public workspace agent', () => {
    expect(resolveMemberOwnDevice(agent, override, true)?.deviceId).toBe('shared-device');
  });

  it("names the owner's own device pick on a private workspace agent", () => {
    const privateAgent = { ...agent, visibility: 'private' as const };
    expect(resolveMemberOwnDevice(privateAgent, override, true)?.deviceId).toBe('my-device');
  });

  it('keeps a member on the fixed shared device', () => {
    expect(resolveMemberOwnDevice(agent, override, false)?.deviceId).toBe('shared-device');
  });
});
