import { beforeEach, describe, expect, it, vi } from 'vitest';

import { killShellTask, peekShellTask } from './shellTaskControl';

const mocks = vi.hoisted(() => ({
  callTool: vi.fn(),
  getCommandOutput: vi.fn(),
  getCommandStatus: vi.fn(),
  getShellCommandStatus: vi.fn(),
  killCommand: vi.fn(),
  killShellCommand: vi.fn(),
}));

vi.mock('@/services/electron/localFileService', () => ({
  localFileService: { getCommandOutput: mocks.getCommandOutput, killCommand: mocks.killCommand },
}));
vi.mock('@/services/device', () => ({
  deviceService: {
    getShellCommandStatus: mocks.getShellCommandStatus,
    killShellCommand: mocks.killShellCommand,
  },
}));
vi.mock('@/services/cloudSandbox', () => ({
  cloudSandboxService: { callTool: mocks.callTool, getCommandStatus: mocks.getCommandStatus },
}));

const ref = { taskId: 'sh-1', topicId: 'topic-1' };

describe('peekShellTask', () => {
  beforeEach(() => vi.clearAllMocks());

  it('peeks a command on this desktop without waiting', async () => {
    mocks.getCommandOutput.mockResolvedValue({ exit_code: 0, running: false, success: true });

    expect(await peekShellTask({ kind: 'ipc' }, ref)).toEqual({
      observation: { exitCode: 0, running: false },
      status: 'ok',
    });
    expect(mocks.getCommandOutput).toHaveBeenCalledWith({ shell_id: 'sh-1', timeout: 0 });
  });

  it('reads a device command in the scope it ran in', async () => {
    mocks.getShellCommandStatus.mockResolvedValue({
      observation: { running: true },
      status: 'ok',
    });

    expect(
      await peekShellTask({ deviceId: 'box', kind: 'device', scope: 'personal' }, ref),
    ).toEqual({ observation: { running: true }, status: 'ok' });
    expect(mocks.getShellCommandStatus).toHaveBeenCalledWith(
      { deviceId: 'box', shellId: 'sh-1' },
      'personal',
    );
  });

  it('reports an unreachable device as unavailable', async () => {
    mocks.getShellCommandStatus.mockResolvedValue({ status: 'unreachable' });

    expect(
      await peekShellTask({ deviceId: 'box', kind: 'device', scope: 'personal' }, ref),
    ).toEqual({ status: 'unavailable' });
  });

  it('reports a sandbox that cannot be peeked', async () => {
    mocks.getCommandStatus.mockResolvedValue({ status: 'unsupported' });

    expect(await peekShellTask({ kind: 'sandbox' }, ref)).toEqual({ status: 'unsupported' });
    expect(mocks.getCommandStatus).toHaveBeenCalledWith('sh-1', 'topic-1');
  });

  it('treats a failed request as unavailable', async () => {
    mocks.getCommandOutput.mockRejectedValue(new Error('ipc gone'));

    expect(await peekShellTask({ kind: 'ipc' }, ref)).toEqual({ status: 'unavailable' });
  });
});

describe('killShellTask', () => {
  beforeEach(() => vi.clearAllMocks());

  it('kills a command on this desktop', async () => {
    mocks.killCommand.mockResolvedValue({ success: true });

    expect(await killShellTask({ kind: 'ipc' }, ref)).toBe(true);
    expect(mocks.killCommand).toHaveBeenCalledWith({ shell_id: 'sh-1' });
  });

  it('kills a device command', async () => {
    mocks.killShellCommand.mockResolvedValue({ status: 'ok' });

    expect(await killShellTask({ deviceId: 'box', kind: 'device', scope: 'workspace' }, ref)).toBe(
      true,
    );
    expect(mocks.killShellCommand).toHaveBeenCalledWith(
      { deviceId: 'box', shellId: 'sh-1' },
      'workspace',
    );
  });

  it('kills a sandbox command in its topic', async () => {
    mocks.callTool.mockResolvedValue({ result: { success: true }, success: true });

    expect(await killShellTask({ kind: 'sandbox' }, ref)).toBe(true);
    expect(mocks.callTool).toHaveBeenCalledWith(
      'killCommand',
      { commandId: 'sh-1' },
      { topicId: 'topic-1' },
    );
  });

  it('reports a refused kill', async () => {
    mocks.killShellCommand.mockResolvedValue({ error: 'not found', status: 'failed' });

    expect(await killShellTask({ deviceId: 'box', kind: 'device', scope: 'personal' }, ref)).toBe(
      false,
    );
  });

  it('cannot kill a sandbox command without its topic', async () => {
    expect(await killShellTask({ kind: 'sandbox' }, { taskId: 'sh-1' })).toBe(false);
    expect(mocks.callTool).not.toHaveBeenCalled();
  });
});
