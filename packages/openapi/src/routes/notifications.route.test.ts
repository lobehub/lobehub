// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `/api/v1/notifications` over real HTTP on PGlite: real auth middlewares,
 * controller, REST service and `NotificationModel`. `notifications.id` is a
 * `uuid` column, so a malformed id must be refused as a 400 before it reaches
 * Postgres, while a well-formed id keeps the model's behaviour.
 */
Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'test' });
process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

const holder = vi.hoisted(() => ({ serverDB: undefined as unknown }));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => holder.serverDB,
}));

const { getTestDB } = await import('@/database/core/getTestDB');
const { eq } = await import('drizzle-orm');
const { apiKeys, notifications, users } = await import('@/database/schemas');
const { buildRouteApp, json, seedUsersAndKeys } = await import('./__tests__/pglite-harness');
const NotificationRoutes = (await import('./notifications.route')).default;

const serverDB = await getTestDB();
holder.serverDB = serverDB;

const { call } = buildRouteApp({ notifications: NotificationRoutes });

const OWNER = 'notif-route-owner';
const KEY = 'sk-lh-notifrouteowner1';

/** Well-formed, but matches no row. */
const MISSING_ID = '3f1c2b9e-6d4a-4f7b-9a1e-2c5d8e7f0a12';

const MALFORMED_IDS: [label: string, id: string][] = [
  ['a non-uuid word', 'not-a-uuid'],
  ['a uuid with a trailing quote', `${MISSING_ID}'`],
  ['a string with a NUL byte', `${MISSING_ID.slice(0, 8)}\u0000${MISSING_ID.slice(9)}`],
  ['an overlong string', 'a'.repeat(4096)],
];

const seedNotification = async (title: string) => {
  const [row] = await serverDB
    .insert(notifications)
    .values({ category: 'agent', content: title, title, type: 'test', userId: OWNER })
    .returning();
  return row;
};

const markRead = (ids: unknown) =>
  call('/notifications/read', { body: { ids }, key: KEY, method: 'POST' });

const expectValidationError = async (res: Response) => {
  expect(res.status).toBe(400);
  expect((await json(res)).code).toBe('validation_error');
};

beforeEach(async () => {
  await serverDB.delete(notifications);
  await serverDB.delete(apiKeys);
  await serverDB.delete(users);
  await seedUsersAndKeys(serverDB, [OWNER], [[KEY, OWNER, null]]);
});

describe('malformed notification ids answer 400', () => {
  it.each(MALFORMED_IDS)('POST /read with %s', async (_label, id) => {
    await expectValidationError(await markRead([MISSING_ID, id]));
  });

  it.each(MALFORMED_IDS)('POST /:id/archive with %s', async (_label, id) => {
    const res = await call(`/notifications/${encodeURIComponent(id)}/archive`, {
      key: KEY,
      method: 'POST',
    });
    await expectValidationError(res);
  });

  it.each(MALFORMED_IDS)('GET / with %s as cursor', async (_label, id) => {
    const res = await call(`/notifications?cursor=${encodeURIComponent(id)}`, { key: KEY });
    await expectValidationError(res);
  });

  it('refuses an oversized POST /read batch and a NUL byte in the category filter', async () => {
    await expectValidationError(await markRead(Array.from({ length: 101 }, () => MISSING_ID)));
    await expectValidationError(
      await call(`/notifications?category=${encodeURIComponent('agent\u0000')}`, { key: KEY }),
    );
  });
});

describe('well-formed ids keep their behaviour', () => {
  it('marks read, archives and pages by cursor', async () => {
    const older = await seedNotification('older');
    const newer = await seedNotification('newer');

    const firstPage = await call('/notifications?limit=1', { key: KEY });
    expect(firstPage.status).toBe(200);
    const [first] = (await json(firstPage)).data;

    const nextPage = await call(`/notifications?limit=1&cursor=${first.id}`, { key: KEY });
    expect(nextPage.status).toBe(200);
    const [second] = (await json(nextPage)).data;
    expect([first.id, second.id].sort()).toEqual([older.id, newer.id].sort());

    expect((await markRead([older.id])).status).toBe(200);
    const archived = await call(`/notifications/${newer.id}/archive`, { key: KEY, method: 'POST' });
    expect(archived.status).toBe(200);

    const rows = await serverDB.select().from(notifications).where(eq(notifications.userId, OWNER));
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(older.id)).toMatchObject({ isArchived: false, isRead: true });
    expect(byId.get(newer.id)).toMatchObject({ isArchived: true, isRead: false });
  });

  it('treats a well-formed id that matches no row as a no-op, not an error', async () => {
    expect((await markRead([MISSING_ID])).status).toBe(200);
    expect(
      (await call(`/notifications/${MISSING_ID}/archive`, { key: KEY, method: 'POST' })).status,
    ).toBe(200);
    expect((await call(`/notifications?cursor=${MISSING_ID}`, { key: KEY })).status).toBe(200);
  });
});
