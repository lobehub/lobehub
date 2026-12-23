// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, threads, topics, users } from '@/database/schemas';

import { AiAgentService } from '../index';
import type * as TopicStartReservation from '../topicStartReservation';

const { acceptLoopTurn, dispatchHeteroAgent, hasPriorAdmission } = vi.hoisted(() => ({
  acceptLoopTurn: vi.fn(),
  dispatchHeteroAgent: vi.fn(),
  hasPriorAdmission: vi.fn(),
}));
vi.mock('../pipeline/heteroDispatch', () => ({ dispatchHeteroAgent }));
vi.mock('@/server/services/agentLoop/accept', () => ({ acceptLoopTurn }));
vi.mock('@/server/services/agentLoop/admission', () => ({ hasPriorAdmission }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));

const db = await getTestDB();
const userId = 'external-' + randomUUID().slice(0, 8);
const agentId = 'agt_' + userId;
const topicId = 'tpc_' + userId;
const service = () => new AiAgentService(db, userId);

const externalAgent = {
  agencyConfig: { heterogeneousProvider: { type: 'claude-code' as const } },
  model: 'gpt-4',
};
const seed = async (
  metadata: Record<string, unknown>,
  agent: Partial<typeof agents.$inferInsert> = externalAgent,
) => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    chatConfig: { newTopicHarness: 'go-v1' },
    id: agentId,
    provider: 'openai',
    slug: userId,
    userId,
    ...agent,
  });
  await db.insert(topics).values({ agentId, id: topicId, metadata, userId } as never);
};
const clean = async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
};
const metadataOf = async () =>
  (await db.select().from(topics).where(eq(topics.id, topicId)))[0].metadata as any;

/** What the dispatch was asked, without the ids each run mints. */
const dispatched = () => {
  const [, context, input] = dispatchHeteroAgent.mock.calls.at(-1)!;
  const text = JSON.stringify({ context, input }, (key, value) =>
    key.endsWith('At') ? undefined : value instanceof Set ? [...value] : value,
  );
  return JSON.parse(text.replaceAll(/msg_\w+/g, 'msg'));
};
const send = (extra: Record<string, unknown> = {}) =>
  service().execAgent({
    agentId,
    appContext: { topicId },
    commandId: 'command-1',
    interactiveStart: true,
    prompt: 'Hello',
    ...extra,
  } as never);
const liveTurn = (id: string, extra: Record<string, unknown> = {}) =>
  db.insert(agentOperations).values({
    agentId,
    id,
    metadata: { loop: { generation: 1 } },
    status: 'waiting_for_human',
    topicId,
    userId,
    ...extra,
  } as never);

beforeEach(() => {
  vi.clearAllMocks();
  hasPriorAdmission.mockResolvedValue(false);
  dispatchHeteroAgent.mockResolvedValue({ operationId: 'op_external', success: true });
  acceptLoopTurn.mockResolvedValue({ engine: 'go-v1', operationId: 'op_go_1' });
});
afterEach(clean);

describe('external agents on a topic of the Go engine', () => {
  it('dispatches exactly what a topic of the previous engine dispatches', async () => {
    await seed({});
    await send();
    const legacy = dispatched();
    await clean();

    await seed({ harness: 'go-v1' });
    await send();

    expect(acceptLoopTurn).not.toHaveBeenCalled();
    expect(dispatched()).toEqual(legacy);
    // The creator answers the agent's permission requests; only a visitor is denied.
    expect(dispatched().context.shareGate).toBeUndefined();
    expect((await metadataOf()).harness).toBe('go-v1');
  });

  it('recognises the topic model of an agent that names no provider', async () => {
    await seed({ harness: 'go-v1' }, { model: 'gpt-4' });
    await db.update(topics).set({ model: 'codex' }).where(eq(topics.id, topicId));
    await send();
    expect(acceptLoopTurn).not.toHaveBeenCalled();
    expect(dispatched().input.heteroType).toBe('codex');
  });

  it('keeps a regular agent of the same topic on the Go engine', async () => {
    await seed({ harness: 'go-v1' }, { model: 'gpt-4' });
    await send();
    expect(acceptLoopTurn).toHaveBeenCalledOnce();
    expect(dispatchHeteroAgent).not.toHaveBeenCalled();
  });

  it('opens a new conversation without the default of the agent', async () => {
    await seed({});
    await send({ appContext: undefined });
    expect(acceptLoopTurn).not.toHaveBeenCalled();
    expect(dispatchHeteroAgent).toHaveBeenCalledOnce();
  });

  it('returns the receipt of a command the Go engine took before the agent changed', async () => {
    await seed({ harness: 'go-v1' });
    hasPriorAdmission.mockResolvedValue(true);
    await send();
    expect(acceptLoopTurn.mock.calls[0][2]).toMatchObject({ replayOnly: true });
    expect(dispatchHeteroAgent).not.toHaveBeenCalled();
  });

  it.each([true, undefined])(
    'refuses to run next to a live Go turn (interactive: %s)',
    { timeout: 20_000 },
    async (interactiveStart) => {
      const turnId = 'op_go_' + userId;
      await seed({
        harness: 'go-v1',
        runningOperation: { engine: 'go-v1', generation: 1, operationId: turnId },
      });
      await liveTurn(turnId);
      await expect(send({ interactiveStart })).rejects.toThrow(/Go worker|remained busy/);
      expect(dispatchHeteroAgent).not.toHaveBeenCalled();

      await db
        .update(agentOperations)
        .set({ status: 'done' })
        .where(eq(agentOperations.id, turnId));
      await send({ interactiveStart });
      expect(dispatchHeteroAgent).toHaveBeenCalledOnce();
    },
  );

  it('refuses to run next to a Go turn that holds the thread', async () => {
    const turnId = 'op_go_' + userId,
      threadId = 'thd_' + userId;
    await seed({ harness: 'go-v1' });
    await db.insert(threads).values({
      id: threadId,
      metadata: {
        loopBranch: {
          activeTurnId: turnId,
          generation: 1,
          historyRev: 1,
          id: 'b',
          tailMessageId: null,
        },
      },
      topicId,
      type: 'continuation',
      userId,
    } as never);
    await liveTurn(turnId, { threadId });
    await expect(send({ appContext: { threadId, topicId } })).rejects.toThrow(/Go worker/);
    await db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, turnId));
    await send({ appContext: { threadId, topicId } });
    expect(dispatchHeteroAgent).toHaveBeenCalledOnce();
  });
});
