import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, users } from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';

import { recordBrowserTiming } from './browserTiming';
import { operationTiming } from './operationTiming';

const db = await getTestDB();
const owner = { userId: 'browser-timing-owner' };
const id = 'op_go_718195b17155573cd9aab18342bc58be';
const timing = { requestMs: 4, responseMs: 15, terminalMs: 800, appliedMs: 818 };
const add = async (overrides: Record<string, unknown> = {}) => {
  await db.insert(users).values({ id: owner.userId });
  const [before] = await db
    .insert(agentOperations)
    .values({
      id,
      ...owner,
      appContext: { sourceBinding: sourceBinding(owner) },
      status: 'done',
      metadata: {
        loop: { deploymentId: 'dev', phase: 'committed', ...overrides },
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
    const result = await operationTiming(db, stored, { limit: 5, offset: 0 });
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

  it.each([
    { phase: 'claimed' },
    { agentShare: { shareId: 'share' } },
    { agentShare: null },
    { accessRevoked: true },
  ])('skips in-flight, revoked and visitor operations (%j)', async (state) => {
    await add(state);
    expect(await recordBrowserTiming(db, 'dev', owner, id, timing)).toBe(false);
  });
});
