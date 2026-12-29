// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { briefRouter } from '../../brief';
import { cleanupTestUser, createTestContext, createTestUser } from './setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const operations = [
  {
    updateComponents: {
      components: [
        { children: ['now', 'line'], component: 'Column', id: 'root' },
        { component: 'Stat', id: 'now', label: '失败率', value: '4.2%' },
        {
          component: 'LineChart',
          data: [
            { x: '0 点', y: 1.1 },
            { x: '6 点', y: 1.6 },
            { x: '12 点', y: 4.2 },
          ],
          format: 'percent',
          id: 'line',
        },
      ],
      surfaceId: 'rate',
    },
    version: '1.0',
  },
];

/** Clients draw `metadata.surface` from whichever read they use, so each must return it as stored. */
describe('brief card, written and read back', () => {
  let userId: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    userId = await createTestUser(testDB);
  });

  afterEach(async () => {
    await cleanupTestUser(testDB, userId);
  });

  it('comes back unchanged from every read, next to a brief with nothing new', async () => {
    const caller = briefRouter.createCaller(createTestContext(userId));
    const { data: carded } = await caller.create({
      summary: '12 点到 4.2%，超过 2% 的线。',
      surface: { operations },
      title: '失败率超线了',
      type: 'insight',
    });
    const { data: unchanged } = await caller.create({
      noChange: true,
      priority: 'normal',
      summary: '和昨天一样。',
      title: '分支巡查',
      type: 'result',
    });
    const surface = carded.metadata?.surface;
    expect(surface).toMatchObject({ surfaceId: 'rate', version: '1.0' });

    const day = 24 * 60 * 60 * 1000;
    const lists = await Promise.all([
      caller.list({}),
      caller.listUnresolved(),
      caller.listNewsByDay({
        endAt: new Date(Date.now() + day),
        startAt: new Date(Date.now() - day),
      }),
    ]);
    for (const { data } of lists) {
      const byId = new Map(data.map((brief) => [brief.id, brief]));
      expect(byId.get(carded.id)?.metadata).toEqual({ surface });
      expect(byId.get(unchanged.id)).toMatchObject({
        metadata: { noChange: true },
        priority: 'info',
      });
    }
    const { data: found } = await caller.find({ id: carded.id });
    expect(found.metadata).toEqual({ surface });
  });

  it('keeps what a decision asks, with its card, and what each answer means', async () => {
    const caller = briefRouter.createCaller(createTestContext(userId));
    const points = [{ label: '不合', note: '已经放了 24 天', text: '还会遇到' }];
    const actions = [
      { key: 'ours', label: '用我写的', note: '只剩 1 项检查', points, type: 'resolve' },
      { key: 'theirs', label: '用贡献者的', note: '7 项检查没过', type: 'resolve' },
    ];
    const { data: asked } = await caller.create({
      actions,
      decision: { points, recommendedAction: 'ours', suggestion: '用我写的' },
      summary: '两边改的是同一个地方。',
      surface: { operations },
      title: '用哪个修法？',
      type: 'decision',
    });

    const { data } = await caller.listUnresolved();
    const { data: found } = await caller.find({ id: asked.id });
    for (const brief of [data.find(({ id }) => id === asked.id), found]) {
      expect(brief?.actions).toEqual(actions);
      expect(brief?.metadata).toEqual({
        decision: { points, recommendedAction: 'ours', suggestion: '用我写的' },
        surface: asked.metadata?.surface,
      });
    }
    expect(asked.metadata?.surface).toMatchObject({ surfaceId: 'rate' });
  });
});
