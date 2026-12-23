// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { agentOperations } from '@/database/schemas';
import { messages, topics } from '@/database/schemas';
import { GetViewResponseSchema } from '@/server/modules/AgentLoop/proto/turn_pb';

import { getTestDB } from '../../../../../packages/database/src/core/getTestDB';
import { clean, ids, seed } from './host/host.testHelper';
import { inspectTurn, stopTurn } from './public';
import { type FakeTurn, fakeTurn, signals, turnId } from './turn/turn.testHelper';

const go = vi.hoisted(() => ({ services: undefined as unknown }));
vi.mock('./turn/services', () => ({ turnServices: () => go.services }));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
let services: FakeTurn;
const writer = vi.fn(async () => true);
const channel = {
  channelId: 'channel',
  holdsWriter: writer,
  jobId: 'job',
  kind: 'channel' as const,
  topicId: ids.topic,
};
const run = { channelRun: { requesterAuthored: true } };
const shared = (shareId: string) => ({ agentShare: { shareId, visitorUserId: 'guest' } });
const start = (metadata: object, values: Partial<typeof agentOperations.$inferInsert> = {}) =>
  seed(db, { operation: { id: turnId, metadata: metadata as never, ...values } });
const phase = (value: string) =>
  services.view.mockResolvedValue(create(GetViewResponseSchema, { found: true, phase: value }));

beforeEach(() => {
  vi.clearAllMocks();
  writer.mockResolvedValue(true);
  go.services = services = fakeTurn(db);
});
afterAll(() => clean(db));

describe('a Channel', () => {
  it('stops the turn whose writer it holds, once', async () => {
    await start(run);
    expect(await stopTurn(db, turnId, channel)).toEqual({ operationId: turnId, success: true });
    expect(signals(services)).toMatchObject([
      { actorId: 'channel:channel', case: 'stop', signalId: `channel-stop:job:${turnId}` },
    ]);
  });

  it('reaches nothing after the reservation, the share or the writer changed', async () => {
    await start(run);
    for (const wrong of [
      { ...channel, topicId: 'other' },
      { ...channel, shareId: 'unrelated' },
    ]) {
      await expect(stopTurn(db, turnId, wrong)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await inspectTurn(db, turnId, wrong)).toBeUndefined();
    }
    writer.mockResolvedValue(false);
    await expect(stopTurn(db, turnId, channel)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await start({});
    expect(await inspectTurn(db, turnId, channel)).toBeUndefined();
    expect(services.signal).not.toHaveBeenCalled();
  });

  it('keeps the writer for as long as a device may still work', async () => {
    await start(run, { status: 'interrupted' });
    const release = { phase: 'committed', stopRequested: false, unknownDeviceOperation: false };
    expect(await inspectTurn(db, turnId, channel)).toEqual(release);
    const loopAction = { dispatchId: 'dispatch', unconfirmed: true };
    await db
      .update(messages)
      .set({ metadata: { loopAction, operationId: turnId } as never })
      .where(eq(messages.id, ids.tool));
    expect(await inspectTurn(db, turnId, channel)).toEqual({
      ...release,
      unknownDeviceOperation: true,
    });
    expect(services.view).not.toHaveBeenCalled();
  });
});

describe('a Topic of the user', () => {
  const caller = {
    agentId: ids.agent,
    kind: 'topic' as const,
    topicId: ids.topic,
    userId: ids.user,
  };

  it.each([
    ['running', 'dispatched'],
    ['parked', 'parked'],
    ['queued', 'queued'],
  ])('is %s', async (value, expected) => {
    await start({ loop: { epoch: 1 } });
    phase(value);
    expect(await inspectTurn(db, turnId, caller)).toMatchObject({ phase: expected });
  });

  it('waits for Go before it is running', async () => {
    await start({});
    expect(await inspectTurn(db, turnId, caller)).toMatchObject({ phase: 'queued' });
  });

  it('does not lend its identity', async () => {
    await start({});
    phase('running');
    for (const key of ['agentId', 'topicId', 'userId', 'workspaceId'])
      expect(await inspectTurn(db, turnId, { ...caller, [key]: 'other' })).toBeUndefined();
    for (const metadata of [
      run,
      { loop: shared('share') },
      { loop: { accessRevoked: true } },
      { loop: { webhookWake: {} } },
    ]) {
      await start(metadata);
      expect(await inspectTurn(db, turnId, caller)).toBeUndefined();
    }
    await start({}, { parentOperationId: 'op_parent' });
    expect(await inspectTurn(db, turnId, caller)).toBeUndefined();
    await start({});
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, ids.topic));
    await expect(inspectTurn(db, turnId, caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

it('lets a visitor stop their own turn and no other', async () => {
  await start({ loop: shared('share') });
  const visitor = {
    actorId: 'guest',
    kind: 'visitor' as const,
    shareId: 'share',
    topicId: ids.topic,
  };
  for (const key of ['actorId', 'shareId', 'topicId'])
    await expect(stopTurn(db, turnId, { ...visitor, [key]: 'other' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  expect(services.signal).not.toHaveBeenCalled();
  await stopTurn(db, turnId, visitor);
  expect(signals(services)).toMatchObject([{ actorId: 'guest', case: 'stop' }]);
});
