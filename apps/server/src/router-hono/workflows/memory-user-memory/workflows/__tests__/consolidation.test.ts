// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { createStepRunner } from '@/server/workflows/testing/stepContext';

const mocks = vi.hoisted(() => ({ db: undefined as unknown, generateObject: vi.fn() }));

vi.mock('@/database/server', () => ({ getServerDB: async () => mocks.db }));
vi.mock('@/server/services/memory/userMemory/auto/runtime', () => ({
  getAutoMemoryRuntime: async () => ({
    billing: {},
    model: 'test-model',
    runtime: { generateObject: mocks.generateObject },
  }),
}));
vi.mock('@/server/services/memory/userMemory/embedding', () => ({
  embedUserMemoryTexts: async () => [undefined],
}));
vi.mock('@/server/services/memory/userMemory/extract', () => ({
  resolveRuntimeAgentConfig: vi.fn(),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({ initModelRuntimeFromDB: vi.fn() }));
vi.mock('../runGuard', () => ({
  checkGuard: async () => ({ result: true }),
  ensureWorkflowStarted: vi.fn(),
}));

const { consolidationHandler } = await import('../consolidation');

const userId = 'consolidation-workflow-user';
const db: LobeChatDatabase = await getTestDB();
mocks.db = db;

/** A context as extraction writes it, waiting to be consolidated. */
const addMemory = async (title: string, minute: number) => {
  const capturedAt = new Date(Date.UTC(2026, 11, 19, 6, minute));
  const [memory] = await db
    .insert(userMemories)
    .values({ capturedAt, lastAccessedAt: capturedAt, memoryLayer: 'context', title, userId })
    .returning();
  await db.insert(userMemoriesContexts).values({
    capturedAt,
    description: title,
    title,
    userId,
    userMemoryId: memory.id,
    userMemoryIds: [memory.id],
  });
};

const run = (workflowRunId: string) =>
  consolidationHandler({
    requestPayload: { automatic: true, userId },
    run: createStepRunner(),
    workflowRunId,
  } as never);

const contexts = async () => {
  const rows = await db.query.userMemoriesContexts.findMany({
    where: eq(userMemoriesContexts.userId, userId),
  });
  return rows.filter((row) => row.synthesizedAt).map((row) => row.title);
};

/** Files a memory under the listed context that shares its first word, else opens a new one. */
const answer = async ({ messages, schema }: any) => {
  const prompt: string = messages[1].content;
  if (schema.name === 'memory_consolidation_route') {
    const [, title] = prompt.match(/标题：(.*)/)!;
    const listed = [...prompt.matchAll(/- context id=(\S+?)：(.*)/g)];
    const match = listed.find(([, , text]) => text.includes(title.split(' ')[0]));
    return { context: match?.[1] ?? 'new', new_context_title: title, route: 'evidence' };
  }
  const label = prompt.match(/领域：(.*)/)![1];
  const known = prompt.match(/^context id=(\S+?)：/m)?.[1] ?? '';
  return {
    contexts: [
      {
        dossiers: [
          {
            existing_dossier: '',
            members: [...prompt.matchAll(/^\[(\S+?)]/gm)].map(([, id]) => id),
            now: label,
            title: label,
          },
        ],
        existing_context: known,
        next_steps: [],
        now: label,
        open_questions: [],
        title: label,
      },
    ],
    unplaced: [],
  };
};

beforeEach(async () => {
  mocks.generateObject.mockReset().mockImplementation(answer);
  await db.insert(users).values({ id: userId });
  // The first run is the backfill; an existing context puts the next ones in incremental mode.
  const [memory] = await db
    .insert(userMemories)
    .values({ lastAccessedAt: new Date(), memoryLayer: 'context', state: 'active', userId })
    .returning();
  await db.insert(userMemoriesContexts).values({
    synthesizedAt: new Date(),
    title: 'Fundraising',
    userId,
    userMemoryId: memory.id,
    userMemoryIds: [memory.id],
  });
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('consolidationHandler, incremental', () => {
  it('opens one context for a new matter that several conversations touched', async () => {
    // 12 memories span two routing steps, so the matter must be known across steps as well.
    for (let i = 0; i < 11; i += 1) await addMemory(`Relocation part ${i}`, i);
    await addMemory('Website launch', 30);

    await run('run-1');

    expect((await contexts()).sort()).toEqual([
      'Fundraising',
      'Relocation part 0',
      'Website launch',
    ]);
  });

  it('still files a memory under a context that already exists', async () => {
    await addMemory('Fundraising second round', 1);

    await run('run-1');

    expect(await contexts()).toEqual(['Fundraising']);
  });

  /** Routes every memory to the first listed context, the way a model picks "the closest one". */
  const routeToClosest = (reply: { confidence: number; route: string }) =>
    mocks.generateObject.mockImplementation(async (payload: any) => {
      if (payload.schema.name !== 'memory_consolidation_route') return answer(payload);
      const prompt: string = payload.messages[1].content;
      return {
        ...reply,
        context: prompt.match(/- context id=(\S+?)：/)![1],
        new_context_title: '',
      };
    });

  it('opens a new context when the model is unsure about an existing one', async () => {
    await addMemory('Office move', 1);
    routeToClosest({ confidence: 0.55, route: 'evidence' });

    await run('run-1');

    expect((await contexts()).sort()).toEqual(['Fundraising', 'Office move']);
  });

  it('keeps a memory whose route is not one it knows', async () => {
    await addMemory('Fundraising second round', 1);
    routeToClosest({ confidence: 0.9, route: 'new' });

    await run('run-1');

    const filed = await db.query.userMemoriesActivities.findMany({
      where: eq(userMemoriesActivities.userId, userId),
    });
    expect(filed).toHaveLength(1);
  });
});
