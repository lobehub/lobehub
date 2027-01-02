// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { getTestDB } from '../../../../../packages/database/src/core/getTestDB';
import { clean, cleanOnceBeforeCases, ids, seed } from './host/host.testHelper';
import { inspectTurn, runsOnGo, stopTurn } from './public';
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

useGoDeployment();
cleanOnceBeforeCases(db);
beforeEach(() => {
  vi.clearAllMocks();
  writer.mockResolvedValue(true);
  go.services = services = fakeTurn(db);
});
afterAll(() => clean(db));

describe('a Channel', () => {
  it.each([
    ['running', 'dispatched'],
    ['parked', 'parked'],
    ['queued', 'queued'],
  ])('learns that its turn is %s', async (value, expected) => {
    await start({ ...run, turn: { epoch: 1 } });
    phase(value);
    expect(await inspectTurn(db, turnId, channel)).toMatchObject({ phase: expected });
  });

  it('learns that its turn waits for Go', async () => {
    await start(run);
    expect(await inspectTurn(db, turnId, channel)).toMatchObject({ phase: 'queued' });
  });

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

  it('controls a turn started in its topic only once its caller vouches for it', async () => {
    const handedOver = { ...channel, startedInTopic: true };
    await start({});
    expect(await inspectTurn(db, turnId, handedOver)).toMatchObject({ phase: 'queued' });
    for (const wrong of [
      { ...handedOver, topicId: 'other' },
      { ...handedOver, shareId: 'unrelated' },
    ])
      expect(await inspectTurn(db, turnId, wrong)).toBeUndefined();
    await expect(stopTurn(db, turnId, channel)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await stopTurn(db, turnId, handedOver)).toMatchObject({ success: true });
  });

  it('keeps the writer for as long as a device may still work', async () => {
    await start(run, { status: 'interrupted' });
    const release = { phase: 'committed', stopRequested: false, unknownDeviceOperation: false };
    expect(await inspectTurn(db, turnId, channel)).toEqual(release);
    const turnAction = { dispatchId: 'dispatch', unconfirmed: true };
    await db
      .update(messages)
      .set({ metadata: { turnAction, operationId: turnId } as never })
      .where(eq(messages.id, ids.tool));
    expect(await inspectTurn(db, turnId, channel)).toEqual({
      ...release,
      unknownDeviceOperation: true,
    });
    expect(services.view).not.toHaveBeenCalled();
  });
});

it('ends the turn of a Channel itself once the engine is gone', async () => {
  await start({ ...run, turn: { epoch: 1 } });
  expect(runsOnGo(turnId)).toBe(true);
  vi.stubEnv('AGENT_RUNTIME_WORKER_URL', '');
  expect(runsOnGo(turnId)).toBe(false);
  expect(await inspectTurn(db, turnId, channel)).toMatchObject({ phase: 'queued' });

  writer.mockResolvedValueOnce(false);
  await expect(stopTurn(db, turnId, channel)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(await inspectTurn(db, turnId, channel)).toMatchObject({ phase: 'queued' });

  await stopTurn(db, turnId, channel);
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  expect(operation.status).toBe('interrupted');
  expect(await inspectTurn(db, turnId, channel)).toMatchObject({ phase: 'committed' });
  expect(services.signal).not.toHaveBeenCalled();
  expect(services.view).not.toHaveBeenCalled();
});

it('lets a visitor stop their own turn and no other', async () => {
  await start({ turn: shared('share') });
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
