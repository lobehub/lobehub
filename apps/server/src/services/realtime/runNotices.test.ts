// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notifyUsers = vi.hoisted(() => vi.fn(async () => {}));
const gateway = vi.hoisted(() => ({ configured: true }));
vi.mock('@/server/services/user/notify', () => ({
  canNotifyUsers: () => gateway.configured,
  notifyUsers,
}));

const scheduled = vi.hoisted(() => [] as Array<Promise<unknown>>);
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (work: () => Promise<unknown> | unknown) => {
    scheduled.push(Promise.resolve().then(work));
  },
}));

const resolveRecipients = vi.hoisted(() => vi.fn(async () => ['owner', 'member-c']));
vi.mock('./recipients', () => ({ resolveRecipients }));

const isOperationVisible = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/database/models/agentRunBoard', () => ({
  AgentRunBoardModel: class {
    isOperationVisible = isOperationVisible;
  },
}));

const { announceRunChange } = await import('./runNotices');

const flush = async () => {
  await Promise.all(scheduled);
};

const db = {} as never;

describe('announceRunChange', () => {
  beforeEach(() => {
    gateway.configured = true;
    scheduled.length = 0;
    notifyUsers.mockClear();
    resolveRecipients.mockClear();
    isOperationVisible.mockClear().mockResolvedValue(true);
  });

  it('tells the workspace when the run is on the team board', async () => {
    announceRunChange({ db, operationId: 'op-1', userId: 'owner', workspaceId: 'ws-1' });
    await flush();

    expect(isOperationVisible).toHaveBeenCalledWith('op-1');
    expect(resolveRecipients).toHaveBeenCalledWith({
      db,
      userIds: ['owner'],
      workspaceId: 'ws-1',
    });
    expect(notifyUsers).toHaveBeenCalledWith('runs', ['owner', 'member-c']);
  });

  it('tells only the owner when the run is not on the board', async () => {
    isOperationVisible.mockResolvedValue(false);
    announceRunChange({ db, operationId: 'op-1', userId: 'owner', workspaceId: 'ws-1' });
    await flush();

    expect(resolveRecipients).not.toHaveBeenCalled();
    expect(notifyUsers).toHaveBeenCalledWith('runs', ['owner']);
  });

  it('tells only the owner outside a workspace without checking the board', async () => {
    announceRunChange({ db, operationId: 'op-1', userId: 'owner' });
    await flush();

    expect(isOperationVisible).not.toHaveBeenCalled();
    expect(notifyUsers).toHaveBeenCalledWith('runs', ['owner']);
  });

  it('skips the check and the send when no gateway can deliver it', async () => {
    gateway.configured = false;
    announceRunChange({ db, operationId: 'op-1', userId: 'owner', workspaceId: 'ws-1' });
    await flush();

    expect(isOperationVisible).not.toHaveBeenCalled();
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('reports a failed lookup without throwing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    isOperationVisible.mockRejectedValueOnce(new Error('db down'));
    announceRunChange({ db, operationId: 'op-1', userId: 'owner', workspaceId: 'ws-1' });
    await flush();

    expect(consoleError).toHaveBeenCalled();
    expect(notifyUsers).not.toHaveBeenCalled();
  });
});
