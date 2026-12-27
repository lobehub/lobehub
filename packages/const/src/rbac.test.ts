import { describe, expect, it } from 'vitest';

import {
  canWorkspaceRoleBeTaskAssignee,
  legacyRoleToWorkspaceRole,
  PERSONAL_DEFAULT_PERMISSIONS,
  WORKSPACE_ROLE_PERMISSIONS,
  WORKSPACE_SYSTEM_ROLES,
  type WorkspaceSystemRoleName,
} from './rbac';

describe('workspace built-in roles', () => {
  it('defines the four-role hierarchy including the standalone Admin role', () => {
    expect(WORKSPACE_SYSTEM_ROLES).toEqual({
      ADMIN: 'workspace_admin',
      MEMBER: 'workspace_member',
      OWNER: 'workspace_owner',
      VIEWER: 'workspace_viewer',
    });
    expect(legacyRoleToWorkspaceRole('admin')).toBe(WORKSPACE_SYSTEM_ROLES.ADMIN);
  });

  it('keeps Admin management rights below the unique Owner boundary', () => {
    const admin = WORKSPACE_ROLE_PERMISSIONS[WORKSPACE_SYSTEM_ROLES.ADMIN];

    expect(admin).toEqual(
      expect.arrayContaining([
        'workspace:update:all',
        'workspace_member:update_role:all',
        'workspace_audit:read:all',
        'api_key:update:all',
      ]),
    );
    expect(admin).not.toEqual(
      expect.arrayContaining(['workspace:billing_manage:all', 'workspace:delete:all']),
    );
  });

  // Agent curation is an Admin job, so `AGENT_UPDATE:all` is what lets
  // `canPerformResourceAction` bypass a shared Agent's Member Permissions —
  // General Access constrains members and viewers, not the Admin. Destroying
  // or rehoming someone else's Agent stays Owner/creator-only.
  it('lets Admin curate other members Agents without granting destructive rights', () => {
    const admin = WORKSPACE_ROLE_PERMISSIONS[WORKSPACE_SYSTEM_ROLES.ADMIN];

    expect(admin).toContain('agent:update:all');
    expect(admin).not.toContain('agent:update:owner');
    expect(admin).toContain('agent:delete:owner');
    expect(admin).not.toContain('agent:delete:all');
  });

  // Project writes are gated by `withScopedPermission('agent:update')`, which
  // accepts either scope; the project model itself lets any such member manage
  // a project they can see, so the viewer exclusion rests on this mapping.
  it('grants project writes to every role except the viewer', () => {
    const canUpdateAgents = (role: WorkspaceSystemRoleName) =>
      WORKSPACE_ROLE_PERMISSIONS[role].some((code) => code.startsWith('agent:update:'));

    expect(canUpdateAgents(WORKSPACE_SYSTEM_ROLES.OWNER)).toBe(true);
    expect(canUpdateAgents(WORKSPACE_SYSTEM_ROLES.ADMIN)).toBe(true);
    expect(canUpdateAgents(WORKSPACE_SYSTEM_ROLES.MEMBER)).toBe(true);
    expect(canUpdateAgents(WORKSPACE_SYSTEM_ROLES.VIEWER)).toBe(false);
  });

  it('allows writable roles but excludes viewers from task assignment', () => {
    expect(canWorkspaceRoleBeTaskAssignee('owner')).toBe(true);
    expect(canWorkspaceRoleBeTaskAssignee('admin')).toBe(true);
    expect(canWorkspaceRoleBeTaskAssignee('member')).toBe(true);
    expect(canWorkspaceRoleBeTaskAssignee('viewer')).toBe(false);
    expect(canWorkspaceRoleBeTaskAssignee('unknown')).toBe(false);
  });

  // Knowledge-base curation mirrors the Agent rule: `KNOWLEDGE_BASE_UPDATE:all`
  // powers the resource-permission manage/browse bypass on restricted KBs,
  // while row-level mutations stay creator/owner-gated by
  // `assertWorkspaceRowManageable`.
  it('keeps non-curated content resources owner-scoped for Admin', () => {
    const admin = WORKSPACE_ROLE_PERMISSIONS[WORKSPACE_SYSTEM_ROLES.ADMIN];

    expect(admin).toContain('knowledge_base:update:all');
    expect(admin).not.toContain('knowledge_base:update:owner');
    expect(admin).not.toContain('knowledge_base:delete:all');

    for (const code of ['document:update:all', 'file:update:all']) {
      expect(admin).not.toContain(code);
    }
  });
});

describe('personal default permissions', () => {
  it('grants only :owner codes plus the shared-registry :all resources', () => {
    for (const code of PERSONAL_DEFAULT_PERMISSIONS) {
      const [resource, , scope] = [code.split(':')[0], code.split(':')[1], code.split(':')[2]];
      if (scope === 'all') {
        // the only :all grants are user_id-bound shared registries
        expect(['agent_label', 'session_group']).toContain(resource);
      } else {
        expect(scope).toBe('owner');
      }
    }
  });

  it('never grants admin or workspace domains', () => {
    for (const code of PERSONAL_DEFAULT_PERMISSIONS) {
      expect(code.startsWith('rbac:')).toBe(false);
      expect(code.startsWith('workspace')).toBe(false);
    }
    expect(PERSONAL_DEFAULT_PERMISSIONS).not.toContain('user:create:all');
    expect(PERSONAL_DEFAULT_PERMISSIONS).not.toContain('user:delete:all');
  });

  it('covers the content actions the OpenAPI surface gates on', () => {
    for (const code of [
      'agent:read:owner',
      'session:read:owner',
      'message:create:owner',
      'topic:read:owner',
      'file:upload:owner',
      'knowledge_base:read:owner',
      'ai_model:read:owner',
      'ai_model:invoke:owner',
      'translation:create:owner',
    ]) {
      expect(PERSONAL_DEFAULT_PERMISSIONS).toContain(code);
    }
  });
});
