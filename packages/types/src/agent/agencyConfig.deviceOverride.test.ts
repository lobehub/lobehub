import { describe, expect, it } from 'vitest';

import { applicableAgentDeviceOverride, resolveAgentAgencyConfig } from './agencyConfig';

describe('resolveAgentAgencyConfig', () => {
  it('applies the fixed member policy to a public Workspace Agent', () => {
    const shared = {
      boundDeviceId: 'shared-device',
      executionTarget: 'device' as const,
      executionTargetSelectionPolicy: 'fixed' as const,
    };

    expect(
      resolveAgentAgencyConfig(
        shared,
        { boundDeviceId: 'member-device', executionTarget: 'local' },
        { visibility: 'public', workspaceId: 'workspace-1' },
      ),
    ).toEqual(shared);
  });

  // A `local` / this-machine pick is per-user even for the owner: the shared
  // row must never reference a personal device (the server rejects it), so the
  // owner's pick lives in the same override slot members use and must merge
  // back at read time — bypassing `fixed`, which constrains members only.
  it("applies the owner's own override on a private Workspace Agent, stripping the member policy", () => {
    expect(
      resolveAgentAgencyConfig(
        {
          boundDeviceId: 'shared-device',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
        },
        { boundDeviceId: 'owner-desktop', executionTarget: 'local' },
        { visibility: 'private', workspaceId: 'workspace-1' },
      ),
    ).toEqual({ boundDeviceId: 'owner-desktop', executionTarget: 'local' });
  });

  // A public Workspace Agent has ONE device selection, shared by everyone: a
  // manager's stale personal override must not route their runs elsewhere.
  it("ignores a manager's personal override on a public Workspace Agent", () => {
    expect(
      resolveAgentAgencyConfig(
        {
          boundDeviceId: 'shared-device',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
        },
        { boundDeviceId: 'manager-desktop', executionTarget: 'local' },
        { canManage: true, visibility: 'public', workspaceId: 'workspace-1' },
      ),
    ).toEqual({ boundDeviceId: 'shared-device', executionTarget: 'device' });
  });

  it("ignores a member's personal override on a public Workspace Agent under the member policy", () => {
    const shared = {
      boundDeviceId: 'shared-device',
      executionTarget: 'device' as const,
      executionTargetSelectionPolicy: 'member' as const,
    };

    expect(
      resolveAgentAgencyConfig(
        shared,
        { boundDeviceId: 'japan-node', executionTarget: 'device' },
        { visibility: 'public', workspaceId: 'workspace-1' },
      ),
    ).toEqual(shared);
  });

  it("applies a member's own 仅我 pick on a public Workspace Agent under the member policy", () => {
    expect(
      resolveAgentAgencyConfig(
        {
          boundDeviceId: 'shared-device',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'member',
        },
        { boundDeviceId: 'own-cloud-machine', executionTarget: 'device', scope: 'self' },
        { visibility: 'public', workspaceId: 'workspace-1' },
      ),
    ).toEqual({
      boundDeviceId: 'own-cloud-machine',
      executionTarget: 'device',
      executionTargetSelectionPolicy: 'member',
    });
  });

  it("applies a manager's own 仅我 pick on a public Workspace Agent, stripping the policy", () => {
    expect(
      resolveAgentAgencyConfig(
        { boundDeviceId: 'shared-device', executionTarget: 'device' },
        { boundDeviceId: 'manager-desktop', executionTarget: 'local', scope: 'self' },
        { canManage: true, visibility: 'public', workspaceId: 'workspace-1' },
      ),
    ).toEqual({ boundDeviceId: 'manager-desktop', executionTarget: 'local' });
  });

  it.each([false, true])(
    'shelves an own 仅我 pick while the shared target is fixed (canManage: %s)',
    (canManage) => {
      expect(
        resolveAgentAgencyConfig(
          {
            boundDeviceId: 'shared-device',
            executionTarget: 'device',
            executionTargetSelectionPolicy: 'fixed',
          },
          { boundDeviceId: 'own-device', executionTarget: 'device', scope: 'self' },
          { canManage, visibility: 'public', workspaceId: 'workspace-1' },
        ),
      ).toMatchObject({ boundDeviceId: 'shared-device', executionTarget: 'device' });
    },
  );

  it('treats a Workspace Agent without visibility as public', () => {
    expect(
      resolveAgentAgencyConfig(
        { executionTarget: 'sandbox' },
        { boundDeviceId: 'member-device', executionTarget: 'device' },
        { workspaceId: 'workspace-1' },
      ),
    ).toEqual({ executionTarget: 'sandbox' });
  });

  it('keeps the shared config (policy stripped) for an owner without an override', () => {
    expect(
      resolveAgentAgencyConfig(
        {
          boundDeviceId: 'shared-device',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
        },
        undefined,
        { canManage: true, visibility: 'public', workspaceId: 'workspace-1' },
      ),
    ).toEqual({ boundDeviceId: 'shared-device', executionTarget: 'device' });
  });

  it('never applies an override on a personal agent', () => {
    expect(
      resolveAgentAgencyConfig(
        { executionTarget: 'sandbox' },
        { boundDeviceId: 'stale-device', executionTarget: 'local' },
        { workspaceId: null },
      ),
    ).toEqual({ executionTarget: 'sandbox' });
  });
});

describe('applicableAgentDeviceOverride', () => {
  const override = { boundDeviceId: 'd', executionTarget: 'device' as const };

  it('keeps an own 仅我 pick on a public Workspace Agent', () => {
    const own = { ...override, scope: 'self' as const };
    expect(applicableAgentDeviceOverride(own, { visibility: 'public', workspaceId: 'w' })).toBe(
      own,
    );
  });

  it('drops an own 仅我 pick while the shared target is fixed', () => {
    expect(
      applicableAgentDeviceOverride(
        { ...override, scope: 'self' as const },
        { selectionPolicy: 'fixed', visibility: 'public', workspaceId: 'w' },
      ),
    ).toBeUndefined();
  });

  it('drops a legacy override on a public Workspace Agent', () => {
    expect(
      applicableAgentDeviceOverride(override, { visibility: 'public', workspaceId: 'w' }),
    ).toBeUndefined();
  });

  it('keeps the override on a private Workspace Agent', () => {
    expect(
      applicableAgentDeviceOverride(override, { visibility: 'private', workspaceId: 'w' }),
    ).toBe(override);
  });
});
