// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { threads, topics, users } from '../../schemas';
import { branchHead, initialBranch, writeBranch } from '../../utils/turnBranch';
import { ThreadModel } from '../thread';
import { TopicModel } from '../topic';

const db = await getTestDB();
const userId = 'branch-owner';
const owner = { userId };
const topicId = 'branch-test';
const threadId = 'branch-thread';

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ ...owner, id: topicId, metadata: { harness: 'go-v1' } });
  await db.insert(threads).values({ ...owner, id: threadId, topicId, type: 'standalone' });
});
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('branch ownership', () => {
  it('claims once per branch, keeps sibling state and rejects stale releases', async () => {
    const candidates = ['first', 'second'].map((activeTurnId) => ({
      ...initialBranch(),
      activeTurnId,
    }));
    const wins = await Promise.all(
      candidates.map((value) => writeBranch(db, owner, topicId, null, null, value)),
    );
    expect(wins.filter(Boolean)).toHaveLength(1);
    const winner = candidates[wins.indexOf(true)];
    expect(await writeBranch(db, owner, topicId, threadId, null, candidates[1])).toBe(true);
    expect(
      await writeBranch(db, owner, topicId, null, candidates[wins.indexOf(false)], initialBranch()),
    ).toBe(false);
    expect(await branchHead(db, owner, topicId)).toEqual(winner);
    expect(await branchHead(db, owner, topicId, threadId)).toEqual(candidates[1]);
    expect(await branchHead(db, { userId: 'stranger' }, topicId)).toBeUndefined();
    expect(await branchHead(db, owner, 'other', threadId)).toBeUndefined();
  });
  it('does not let a metadata replacement replace or erase a private branch head', async () => {
    const head = { ...initialBranch(), activeTurnId: 'protected' };
    await writeBranch(db, owner, topicId, null, null, head);
    await writeBranch(db, owner, topicId, threadId, null, head);
    const stale = { metadata: { turnBranch: { activeTurnId: 'other' }, title: 'edit' } };
    await new TopicModel(db, userId).update(topicId, stale as never);
    await new ThreadModel(db, userId).update(threadId, stale as never);
    expect(await branchHead(db, owner, topicId)).toEqual(head);
    expect(await branchHead(db, owner, topicId, threadId)).toEqual(head);
  });

  // Its output is only stored while the mark of the topic names its run.
  it('adds an external agent in a thread to the mark of a running turn, and keeps the turn', async () => {
    const model = new TopicModel(db, userId);
    const turn = {
      assistantMessageId: 'a',
      engine: 'go-v1' as const,
      operationId: 'op_1798459200000_agt_a_tpc_turn_go_0123456789abcdef',
    };
    const mark = async (patch: object) => {
      await model.updateMetadata(topicId, patch as never);
      return (await model.findById(topicId))?.metadata?.runningOperation;
    };
    await model.updateMetadata(topicId, { runningOperation: turn });
    const child = { assistantMessageId: 'b', operationId: 'op_external', threadId };

    expect(await mark({ runningOperation: child })).toEqual({ ...turn, childOperations: [child] });
    expect(await mark({ runningOperation: null })).toEqual({ ...turn, childOperations: [child] });
    expect(
      await mark({ runningOperation: { assistantMessageId: 'c', operationId: 'op_main' } }),
    ).toEqual({ ...turn, childOperations: [child] });
    expect(await model.settleRunningOperation(topicId, 'op_external')).toMatchObject({
      status: 'settled',
      threadId,
    });
    expect(await mark({})).toEqual({ ...turn, childOperations: [] });
  });
  it.each(['null', '[{"title":"lost"}]'])('starts a branch over stored %s', async (metadata) => {
    await db
      .update(topics)
      .set({ metadata: sql`${metadata}::jsonb` })
      .where(eq(topics.id, topicId));
    const head = initialBranch();
    expect(await writeBranch(db, owner, topicId, null, null, head)).toBe(true);
    const [row] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(row.metadata).toEqual({ turnBranch: head });
  });
});
