// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { briefs, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { BriefModel } from '../brief';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'brief-expiry-user';
const otherUserId = 'brief-expiry-other';
const NIGHTLY = 'agent-signal:nightly-review';
const PAST = '2026-05-14T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

const proposal = (expiresAt?: string, status?: string) => ({
  agentSignal: {
    nightlySelfReview: {
      localDate: '2026-05-13',
      selfReviewProposal: { expiresAt, proposalKey: 'key', status },
    },
  },
});

const seedBrief = async (title: string, overrides: Partial<typeof briefs.$inferInsert> = {}) => {
  const [brief] = await serverDB
    .insert(briefs)
    .values({
      priority: 'normal',
      summary: title,
      title,
      trigger: NIGHTLY,
      type: 'decision',
      userId,
      ...overrides,
    })
    .returning();
  return brief;
};

const readBrief = async (id: string) => {
  const [row] = await serverDB.select().from(briefs).where(eq(briefs.id, id));
  return row;
};

const cleanup = () => serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(cleanup);

describe('expired self-review proposals', () => {
  it('leave the pending feed the moment they expire', async () => {
    await seedBrief('overdue', { metadata: proposal(PAST, 'pending') });
    await seedBrief('open', { metadata: proposal(FUTURE, 'pending') });
    // Being applied right now: its outcome still has to be shown.
    await seedBrief('applying', { metadata: proposal(PAST, 'applying') });
    // Nothing that expires, whatever is in the metadata.
    await seedBrief('no expiry', { metadata: proposal(undefined, 'pending') });
    await seedBrief('no metadata');
    await seedBrief('task', { metadata: proposal(PAST, 'pending'), trigger: 'task' });
    await seedBrief('no trigger', { trigger: null });

    const rows = await new BriefModel(serverDB, userId).listUnresolvedEnriched();

    expect(rows.map(({ brief }) => brief.title).sort()).toEqual(
      ['applying', 'no expiry', 'no metadata', 'no trigger', 'open', 'task'].sort(),
    );
  });

  it('are closed for every user, keeping the rest of the brief', async () => {
    const mine = await seedBrief('mine', { metadata: proposal(PAST, 'pending') });
    const stale = await seedBrief('stale', { metadata: proposal(PAST, 'stale') });
    const theirs = await seedBrief('theirs', {
      metadata: proposal(PAST),
      userId: otherUserId,
    });
    const open = await seedBrief('open', { metadata: proposal(FUTURE, 'pending') });
    const answered = await seedBrief('answered', {
      metadata: proposal(PAST, 'pending'),
      resolvedAction: 'dismiss',
      resolvedAt: new Date(PAST),
    });

    expect(await BriefModel.expireOverdueProposals(serverDB)).toBe(3);

    const closed = await readBrief(mine.id);
    expect(closed).toMatchObject({ readAt: null, resolvedAction: 'expired' });
    expect(closed.resolvedAt).toBeInstanceOf(Date);
    expect(closed.metadata).toEqual(proposal(PAST, 'expired'));
    // Its own final status says more than "expired" would.
    expect(await readBrief(stale.id)).toMatchObject({
      metadata: proposal(PAST, 'stale'),
      resolvedAction: 'expired',
    });
    expect((await readBrief(theirs.id)).metadata).toEqual(proposal(PAST, 'expired'));
    expect((await readBrief(open.id)).resolvedAt).toBeNull();
    expect((await readBrief(answered.id)).resolvedAction).toBe('dismiss');
    expect(await BriefModel.expireOverdueProposals(serverDB)).toBe(0);
  });

  it('are closed a bounded number at a time', async () => {
    for (const title of ['a', 'b', 'c'])
      await seedBrief(title, { metadata: proposal(PAST, 'pending') });

    expect(await BriefModel.expireOverdueProposals(serverDB, { limit: 2 })).toBe(2);
    expect(await BriefModel.expireOverdueProposals(serverDB, { limit: 2 })).toBe(1);
  });
});
