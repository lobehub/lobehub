import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, users } from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';

import { recordBrowserTiming } from './browserTiming';
import { operationTiming } from './operationTiming';

const db = await getTestDB();
const owner = { userId: 'browser-timing-owner' };
const id = 'op_1798459200000_agt_a_tpc_b_go_718195b17155573cd9aab18342bc58be';
const timing = { requestMs: 4, responseMs: 15, terminalMs: 800, appliedMs: 818 };
const add = async (overrides: Record<string, unknown> = {}, status = 'done') => {
  await db.insert(users).values({ id: owner.userId });
  const [before] = await db
    .insert(agentOperations)
    .values({
      id,
      ...owner,
      appContext: { sourceBinding: sourceBinding(owner) },
      status: status as 'done',
      metadata: {
        // What Go adds when it stores the end.
        loop: { commitId: 'commit', deploymentId: 'dev', epoch: 1, ...overrides },
        unrelated: 'keep',
      },
    })
    .returning();
  return before;
};

afterEach(async () => {
  await db.delete(users).where(eq(users.id, owner.userId));
  await db.delete(agentOperations).where(eq(agentOperations.id, id));
});

describe('browser timing annotations', () => {
  it('reads a page exit back by operation without a fabricated application time', async () => {
    const op = await add();
    const observed = { requestMs: 5, responseMs: 15, terminalMs: 600, exitMs: 605 };
    expect(await recordBrowserTiming(db, 'dev', owner, id, observed)).toBe(true);
    expect(await recordBrowserTiming(db, 'dev', owner, id, timing)).toBe(false);
    const [stored] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
    expect(stored.updatedAt).toEqual(op.updatedAt);
    const result = await operationTiming(stored, { limit: 5, offset: 0 });
    expect(result.browser).toEqual(observed);
    expect(result.browser).not.toHaveProperty('appliedMs');
  });

  it('accepts exactly one report without changing the execution state or timestamps', async () => {
    const before = await add();
    const report = () => recordBrowserTiming(db, 'dev', owner, id, timing);
    expect((await Promise.all([report(), report()])).sort()).toEqual([false, true]);
    const [after] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
    expect(after).toEqual({
      ...before,
      metadata: { ...before.metadata, loopBrowserTiming: timing },
    });
  });

  it('rejects a mismatched owner, deployment or workspace before accepting the owner', async () => {
    await add();
    expect(await recordBrowserTiming(db, 'other', owner, id, timing)).toBe(false);
    expect(await recordBrowserTiming(db, 'dev', { userId: 'other' }, id, timing)).toBe(false);
    expect(
      await recordBrowserTiming(db, 'dev', { ...owner, workspaceId: 'team' }, id, timing),
    ).toBe(false);
    expect(await recordBrowserTiming(db, 'dev', owner, id, timing)).toBe(true);
  });

  it.each(['error', 'interrupted', 'abandoned'])('accepts a turn that is %s', async (status) => {
    // The end of a turn whose conversation was deleted has no commit.
    await add({ commitId: undefined }, status);
    expect(await recordBrowserTiming(db, 'dev', owner, id, timing)).toBe(true);
  });

  it.each(['running', 'waiting_for_human', 'idle'])('skips a turn that is %s', async (status) => {
    await add({ commitId: undefined }, status);
    expect(await recordBrowserTiming(db, 'dev', owner, id, timing)).toBe(false);
  });

  it.each([{ agentShare: { shareId: 'share' } }, { agentShare: null }])(
    'skips the turns of visitors (%j)',
    async (state) => {
      await add(state);
      expect(await recordBrowserTiming(db, 'dev', owner, id, timing)).toBe(false);
    },
  );
});
