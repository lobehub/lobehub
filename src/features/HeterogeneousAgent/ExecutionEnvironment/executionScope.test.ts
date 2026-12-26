import { describe, expect, it } from 'vitest';

import { resolveExecutionScope, resolveRunSource } from './executionScope';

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
