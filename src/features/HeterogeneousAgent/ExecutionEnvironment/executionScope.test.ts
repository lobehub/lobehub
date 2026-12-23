import { describe, expect, it } from 'vitest';

import { resolveExecutionScope, resolvePanelSelection, resolveRunSource } from './executionScope';

const base = {
  canManageAgent: false,
  hasOverride: false,
  isWorkspaceAgent: true,
  policy: 'member' as const,
  visibility: 'public' as const,
};

describe('resolveExecutionScope', () => {
  it('has no scopes for a personal agent', () => {
    expect(resolveExecutionScope({ ...base, isWorkspaceAgent: false })).toEqual({
      canEditDefault: false,
      canEditSelf: false,
      initialScope: undefined,
      scoped: false,
    });
  });

  it('has no scopes for a private workspace agent, whose only runner is its owner', () => {
    expect(
      resolveExecutionScope({ ...base, canManageAgent: true, visibility: 'private' }).scoped,
    ).toBe(false);
  });

  it('opens a manager on the workspace default until they keep a choice of their own', () => {
    expect(resolveExecutionScope({ ...base, canManageAgent: true })).toEqual({
      canEditDefault: true,
      canEditSelf: true,
      initialScope: 'workspace',
      scoped: true,
    });
    expect(
      resolveExecutionScope({ ...base, canManageAgent: true, hasOverride: true }).initialScope,
    ).toBe('self');
  });

  it('gives nobody an own choice while the default is fixed, managers included', () => {
    expect(resolveExecutionScope({ ...base, canManageAgent: true, policy: 'fixed' })).toEqual({
      canEditDefault: true,
      canEditSelf: false,
      initialScope: 'workspace',
      scoped: true,
    });
  });

  it('opens a member on the shared default, which they may change under the member policy', () => {
    expect(resolveExecutionScope(base)).toEqual({
      canEditDefault: true,
      canEditSelf: true,
      initialScope: 'workspace',
      scoped: true,
    });
    expect(resolveExecutionScope({ ...base, hasOverride: true }).initialScope).toBe('self');
  });

  it('shows a member the fixed default when admins fixed it', () => {
    expect(resolveExecutionScope({ ...base, hasOverride: true, policy: 'fixed' })).toEqual({
      canEditDefault: false,
      canEditSelf: false,
      initialScope: 'workspace',
      scoped: true,
    });
  });
});

describe('resolveRunSource', () => {
  it('names no source when there is only one scope', () => {
    expect(resolveRunSource({ ...base, isWorkspaceAgent: false })).toBeUndefined();
  });

  it('follows the default until the caller keeps a choice of their own', () => {
    expect(resolveRunSource(base)).toBe('default');
    expect(resolveRunSource({ ...base, hasOverride: true })).toBe('self');
  });

  it('reports a member held on a fixed default, even with a dormant choice', () => {
    expect(resolveRunSource({ ...base, hasOverride: true, policy: 'fixed' })).toBe('fixed');
  });

  it('reports a manager on a fixed default too', () => {
    expect(
      resolveRunSource({ ...base, canManageAgent: true, hasOverride: true, policy: 'fixed' }),
    ).toBe('fixed');
  });
});

describe('resolvePanelSelection', () => {
  const view = {
    canEditDefault: true,
    canEditSelf: true,
    hasOverride: false,
    workspaceDefault: { deviceId: 'shared-box', target: 'device' as const },
  };
  const effective = {
    deviceId: 'my-mac',
    isPending: false,
    isSelectable: true,
    target: 'device' as const,
  };

  it('shows the shared default on the workspace tab, whatever the caller runs on', () => {
    expect(resolvePanelSelection({ ...view, scope: 'workspace' }, effective)).toEqual({
      deviceId: 'shared-box',
      isSelectable: true,
      target: 'device',
    });
  });

  it('locks the workspace tab for someone who cannot edit the default', () => {
    expect(
      resolvePanelSelection({ ...view, canEditDefault: false, scope: 'workspace' }, effective)
        .isSelectable,
    ).toBe(false);
  });

  it('selects nothing on the own tab while the caller follows the default', () => {
    expect(resolvePanelSelection({ ...view, scope: 'self' }, effective)).toEqual({
      isSelectable: true,
    });
  });

  it("shows the caller's own choice on the own tab", () => {
    expect(resolvePanelSelection({ ...view, hasOverride: true, scope: 'self' }, effective)).toEqual(
      {
        deviceId: 'my-mac',
        isSelectable: true,
        target: 'device',
      },
    );
  });

  it('keeps the effective target when there are no scopes', () => {
    expect(resolvePanelSelection({ ...view, scope: undefined }, effective)).toEqual({
      deviceId: 'my-mac',
      isSelectable: true,
      target: 'device',
    });
  });
});
