// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TrashModel } from '@/database/models/trash';
import { trashItems, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { TRASH_HANDLERS } from '../handlers';
import { TrashService } from '../index';

vi.mock('@/server/services/worktreeCleanup', () => ({ scheduleWorktreeCleanup: vi.fn() }));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(() => ({ deleteFile: vi.fn(), deleteFiles: vi.fn() })),
}));

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'trash-unhandled-user';

let service: TrashService;
let trashModel: TrashModel;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
  service = new TrashService(serverDB, userId);
  trashModel = new TrashModel(serverDB, userId);
});

afterEach(async () => {
  await serverDB.delete(users);
});

/**
 * Registry rows of a kind this server has no handler for: written by a build
 * that had the handler (an extension, a newer version), then read by one that
 * does not. They must stay in the bin untouched and never break the bin.
 */
describe('TrashService with registry rows of a kind it has no handler for', () => {
  const unhandled = 'channel' as const;

  const registerUnhandled = (deletedAt = new Date()) =>
    trashModel.register({
      deletedAt,
      root: { projectId: null, resourceId: randomUUID(), resourceType: unhandled, title: 'x' },
    });

  const registerWidget = (deletedAt = new Date()) =>
    trashModel.register({
      deletedAt,
      root: { projectId: null, resourceId: 'wgt_1', resourceType: 'widget', title: 'w' },
    });

  it('runs without a handler for that kind', () => {
    expect(TRASH_HANDLERS[unhandled]).toBeUndefined();
  });

  it('leaves them out of the list and the counts', async () => {
    await registerUnhandled();
    const widget = await registerWidget();

    const { items } = await service.list();
    expect(items.map((i) => i.id)).toEqual([widget.id]);
    expect(await service.countByType()).toEqual({ widget: 1 });
  });

  it('empties the bin around them instead of failing the request', async () => {
    const row = await registerUnhandled();

    expect(await service.emptyTrash()).toEqual({ blocked: 0, hasMore: false, purged: 0 });
    expect((await serverDB.select().from(trashItems)).map((r) => r.id)).toEqual([row.id]);
  });

  it('reports a restore or purge by id as failed and keeps the row', async () => {
    const row = await registerUnhandled();

    expect(await service.restore([row.id])).toEqual({
      failed: [{ code: 'notFound', id: row.id }],
      restored: [],
    });
    expect(await service.purge([row.id])).toEqual({ blocked: [row.id], purged: 0 });
    expect((await serverDB.select().from(trashItems)).map((r) => r.id)).toEqual([row.id]);
  });

  it('skips them in the expiry sweep instead of failing on every run', async () => {
    const longAgo = new Date('2020-01-01T00:00:00Z');
    await registerUnhandled(longAgo);

    const outcome = await TrashService.sweepExpired(serverDB, { now: new Date() });
    expect(outcome).toMatchObject({ failed: 0, purged: 0 });
  });
});
