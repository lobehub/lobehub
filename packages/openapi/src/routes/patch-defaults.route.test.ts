// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * PATCH over real HTTP on PGlite: a field the request leaves out keeps its
 * stored value, even when the create schema has a default for it.
 */
Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'test' });
process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

const holder = vi.hoisted(() => ({ serverDB: undefined as unknown }));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => holder.serverDB,
}));

const { getTestDB } = await import('@/database/core/getTestDB');
const { agentEvalBenchmarks, apiKeys, permissions, rolePermissions, roles, userRoles, users } =
  await import('@/database/schemas');
const { getScopePermissions } = await import('@/utils/rbac');
const { buildRouteApp, json, seedUsersAndKeys } = await import('./__tests__/pglite-harness');
const EvalRoutes = (await import('./eval.route')).default;
const PermissionRoutes = (await import('./permissions.route')).default;
const RoleRoutes = (await import('./roles.route')).default;

const serverDB = await getTestDB();
holder.serverDB = serverDB;

const { call } = buildRouteApp({
  eval: EvalRoutes,
  permissions: PermissionRoutes,
  roles: RoleRoutes,
});

const ADMIN = 'patch-defaults-admin';
const KEY = 'sk-lh-patchdefaults001';

const patch = async (path: string, body: Record<string, unknown>) => {
  const res = await call(path, { body, key: KEY, method: 'PATCH' });
  expect(res.status).toBe(200);
  return (await json(res)).data;
};

beforeEach(async () => {
  await serverDB.delete(agentEvalBenchmarks);
  await serverDB.delete(roles);
  await serverDB.delete(permissions);
  await serverDB.delete(apiKeys);
  await serverDB.delete(users);
  await seedUsersAndKeys(serverDB, [ADMIN], [[KEY, ADMIN, null]]);

  const [admin] = await serverDB
    .insert(roles)
    .values({ displayName: 'Admin', name: 'admin' })
    .returning();
  const granted = await serverDB
    .insert(permissions)
    .values(
      (['RBAC_PERMISSION_UPDATE', 'RBAC_ROLE_UPDATE'] as const)
        .flatMap((key) => getScopePermissions(key, ['ALL']))
        .map((code) => ({ category: 'rbac', code, name: code })),
    )
    .returning();
  await serverDB
    .insert(rolePermissions)
    .values(granted.map(({ id }) => ({ permissionId: id, roleId: admin.id })));
  await serverDB.insert(userRoles).values({ roleId: admin.id, userId: ADMIN });
});

describe('PATCH /roles/:id', () => {
  it('keeps a disabled role disabled', async () => {
    const [role] = await serverDB
      .insert(roles)
      .values({ displayName: 'Editor', isActive: false, name: 'editor' })
      .returning();

    expect(await patch(`/roles/${role.id}`, { displayName: 'Editors' })).toMatchObject({
      displayName: 'Editors',
      isActive: false,
    });
  });

  it('can change the display name of a system role', async () => {
    const [role] = await serverDB
      .insert(roles)
      .values({ displayName: 'Owner', isSystem: true, name: 'owner' })
      .returning();

    expect(await patch(`/roles/${role.id}`, { displayName: 'Owners' })).toMatchObject({
      displayName: 'Owners',
      isSystem: true,
    });
  });
});

describe('PATCH /permissions/:id', () => {
  it('keeps a disabled permission disabled', async () => {
    const [permission] = await serverDB
      .insert(permissions)
      .values({ category: 'file', code: 'file:read', isActive: false, name: 'Read files' })
      .returning();

    expect(await patch(`/permissions/${permission.id}`, { name: 'Read any file' })).toMatchObject({
      isActive: false,
      name: 'Read any file',
    });
  });
});

describe('PATCH /eval/benchmarks/:id', () => {
  it('keeps the rubrics', async () => {
    const rubrics = [
      { config: { value: '42' }, id: 'exact', name: 'Exact answer', type: 'equals', weight: 1 },
    ];
    const res = await call('/eval/benchmarks', {
      body: { identifier: 'math', name: 'Math', rubrics },
      key: KEY,
      method: 'POST',
    });
    expect(res.status).toBe(201);
    const { id } = (await json(res)).data;

    expect(await patch(`/eval/benchmarks/${id}`, { name: 'Maths' })).toMatchObject({
      name: 'Maths',
      rubrics,
    });
  });
});
