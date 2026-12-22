import { Code } from '@connectrpc/connect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { inspectTurn, stopTurn } from './public';

const mocks = vi.hoisted(() => ({
  append: vi.fn(),
  authorize: vi.fn(),
  read: vi.fn(),
  schedule: vi.fn(),
  stop: vi.fn(),
  tools: vi.fn(),
  writer: vi.fn(),
}));
vi.mock('@/server/modules/AgentLoop/configuration', () => ({
  requireLoopDeployment: () => ({}),
  readLoopDeployment: vi.fn(),
}));
vi.mock('./capabilities', () => ({ negotiate: vi.fn() }));
vi.mock('./deviceDiscovery', () => ({ registeredPresence: vi.fn() }));
vi.mock('./traceArchive/authority', () => ({
  currentGoSnapshot: vi.fn(),
  currentGoSnapshots: vi.fn(),
}));
vi.mock('./visitor', () => ({ issueVisitorTicket: vi.fn() }));
vi.mock('./workspaceDevice', () => ({
  workspaceDeviceFeature: vi.fn(),
  workspaceDeviceGrant: vi.fn(),
}));
vi.mock('./execution', () => ({ listTurnTools: mocks.tools }));
vi.mock('./inbox', () => ({
  appendCommand: mocks.append,
  scheduleCommand: mocks.schedule,
  stopLoopTurn: mocks.stop,
}));
vi.mock('./transaction', () => ({
  readTurn: mocks.read,
  assertStillAuthorized: mocks.authorize,
  controlledTurn: async (
    _db: unknown,
    _config: unknown,
    id: string,
    _change: unknown,
    apply: (turn: unknown) => unknown,
  ) => apply(await mocks.read(id)),
}));

const db = {} as LobeChatDatabase;
const id = 'op_go_opaque';
const caller = {
  kind: 'channel' as const,
  topicId: 'topic',
  channelId: 'channel',
  jobId: 'job',
  holdsWriter: mocks.writer,
};
const turn = (phase = 'dispatched') => ({
  db: { locked: true },
  state: { phase, stopRequested: false },
  row: { topicId: 'topic', metadata: { channelRun: { requesterAuthored: true } } },
});

describe('Channel and visitor public control', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.writer.mockResolvedValue(true);
    mocks.read.mockResolvedValue(turn());
    mocks.append.mockResolvedValue({ eventId: 'command' });
  });
  it('checks the physical writer under the same lock and emits an idempotent stop', async () => {
    await expect(stopTurn(db, id, caller)).resolves.toEqual({ success: true, operationId: id });
    expect(mocks.writer).toHaveBeenCalledExactlyOnceWith({ locked: true });
    expect(mocks.append).toHaveBeenCalledExactlyOnceWith(
      turn(),
      expect.objectContaining({
        actorId: 'channel:channel',
        commandId: 'channel-stop:job:' + id,
        kind: 'stop',
      }),
      expect.any(String),
    );
    expect(mocks.schedule).toHaveBeenCalledWith(db, {}, 'command');
    mocks.read.mockResolvedValue(turn('committed'));
    await stopTurn(db, id, caller);
    expect(mocks.append).toHaveBeenCalledTimes(1);
  });
  it('does not grant access when a reservation, share, or writer has changed', async () => {
    for (const wrong of [
      { ...caller, topicId: 'other' },
      { ...caller, shareId: 'unrelated' },
    ]) {
      await expect(stopTurn(db, id, wrong)).rejects.toMatchObject({ code: Code.PermissionDenied });
      expect(await inspectTurn(db, id, wrong)).toBeUndefined();
    }
    mocks.writer.mockResolvedValue(false);
    await expect(stopTurn(db, id, caller)).rejects.toMatchObject({ code: Code.PermissionDenied });
    mocks.read.mockResolvedValue({ ...turn(), row: { topicId: 'topic', metadata: {} } });
    expect(await inspectTurn(db, id, caller)).toBeUndefined();
    expect(mocks.append).not.toHaveBeenCalled();
    expect(mocks.tools).not.toHaveBeenCalled();
  });
  it.each(['claimed', 'unknown', 'completed'])(
    'retains a terminal writer while its device action is %s',
    async (status) => {
      mocks.read.mockResolvedValue(turn('committed'));
      mocks.tools.mockResolvedValue([
        { executor: 'server', status: 'unknown' },
        { executor: 'device', status },
      ]);
      expect(await inspectTurn(db, id, caller)).toMatchObject({
        phase: 'committed',
        unknownDeviceOperation: status !== 'completed',
      });
    },
  );
  it.each([0, 1])(
    'requires evidence of device exit if the execution vanished at epoch %i',
    async (epoch) => {
      const lost = turn('committed');
      mocks.read.mockResolvedValue({
        ...lost,
        state: { ...lost.state, commitId: 'execution-missing', epoch },
      });
      mocks.tools.mockResolvedValue([]);
      expect(await inspectTurn(db, id, caller)).toMatchObject({
        unknownDeviceOperation: epoch > 0,
      });
    },
  );
  it('binds an ordinary Topic to its exact account, workspace, agent and live grant', async () => {
    const scope = {
      kind: 'topic' as const,
      topicId: 'topic',
      userId: 'owner',
      agentId: 'agent',
      workspaceId: 'team',
    };
    const ordinary = { ...turn(), row: { ...scope, metadata: {} } };
    mocks.read.mockResolvedValue(ordinary);
    expect(await inspectTurn(db, id, scope)).toMatchObject({
      phase: 'dispatched',
      stopRequested: false,
    });
    expect(mocks.authorize).toHaveBeenCalledExactlyOnceWith(ordinary);
    mocks.authorize.mockClear();
    for (const key of ['topicId', 'userId', 'agentId', 'workspaceId']) {
      expect(await inspectTurn(db, id, { ...scope, [key]: 'other' })).toBeUndefined();
    }
    for (const state of [
      { agentShare: {} },
      { accessRevoked: true },
      { child: {} },
      { webhookWake: {} },
    ]) {
      mocks.read.mockResolvedValue({ ...ordinary, state: { ...ordinary.state, ...state } });
      expect(await inspectTurn(db, id, scope)).toBeUndefined();
    }
    mocks.read.mockResolvedValue({
      ...ordinary,
      row: { ...ordinary.row, metadata: turn().row.metadata },
    });
    expect(await inspectTurn(db, id, scope)).toBeUndefined();
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.tools).not.toHaveBeenCalled();
  });
  it('passes both share and topic to the visitor-specific stop', async () => {
    const scope = { topicId: 'topic', shareId: 'share' };
    await stopTurn(db, id, { kind: 'visitor', actorId: 'guest', ...scope });
    expect(mocks.stop).toHaveBeenCalledExactlyOnceWith(db, id, 'guest', scope);
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
