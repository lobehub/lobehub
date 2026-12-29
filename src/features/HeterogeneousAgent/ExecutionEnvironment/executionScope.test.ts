import { describe, expect, it } from 'vitest';

import { resolveExecutionScope } from './executionScope';

const base = {
  canManageAgent: false,
  isWorkspaceAgent: true,
  policy: 'member' as const,
  visibility: 'public' as const,
};

describe('resolveExecutionScope', () => {
  it('has no scopes for a personal agent', () => {
    expect(resolveExecutionScope({ ...base, isWorkspaceAgent: false })).toEqual({
      canEditDefault: false,
      canEditSelf: false,
      scoped: false,
    });
  });

  it('has no scopes for a private workspace agent, whose only runner is its owner', () => {
    expect(
      resolveExecutionScope({ ...base, canManageAgent: true, visibility: 'private' }).scoped,
    ).toBe(false);
  });

  it('lets a manager edit both the workspace default and their own choice under member policy', () => {
    expect(resolveExecutionScope({ ...base, canManageAgent: true })).toEqual({
      canEditDefault: true,
      canEditSelf: true,
      scoped: true,
    });
  });

  it('gives nobody an own choice while the default is fixed, managers included', () => {
    expect(resolveExecutionScope({ ...base, canManageAgent: true, policy: 'fixed' })).toEqual({
      canEditDefault: true,
      canEditSelf: false,
      scoped: true,
    });
  });

  it('lets a member edit both the shared default and their own choice under member policy', () => {
    expect(resolveExecutionScope(base)).toEqual({
      canEditDefault: true,
      canEditSelf: true,
      scoped: true,
    });
  });

  it('locks both rows for a member when admins fixed the default', () => {
    expect(resolveExecutionScope({ ...base, policy: 'fixed' })).toEqual({
      canEditDefault: false,
      canEditSelf: false,
      scoped: true,
    });
  });
});
