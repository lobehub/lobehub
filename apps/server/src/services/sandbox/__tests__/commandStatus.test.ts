import { describe, expect, it, vi } from 'vitest';

import { readSandboxCommandStatus } from '../commandStatus';

const sandbox = (commandOutputPeek: boolean, reply: Record<string, unknown> = {}) => ({
  callTool: vi.fn(async () => ({ result: null, success: true, ...reply })),
  capabilities: { commandOutputPeek } as any,
});

describe('readSandboxCommandStatus', () => {
  it('does not read a provider whose output reads are consumed', async () => {
    const provider = sandbox(false);

    expect(await readSandboxCommandStatus(provider, 'cmd-1')).toEqual({ status: 'unsupported' });
    expect(provider.callTool).not.toHaveBeenCalled();
  });

  it('reads the command state', async () => {
    const provider = sandbox(true, { result: { exitCode: 0, running: false, success: true } });

    expect(await readSandboxCommandStatus(provider, 'cmd-1')).toEqual({
      observation: { exitCode: 0, running: false },
      status: 'ok',
    });
    expect(provider.callTool).toHaveBeenCalledWith('getCommandOutput', { commandId: 'cmd-1' });
  });

  it('reads a recreated sandbox as a command that is gone', async () => {
    const provider = sandbox(true, { result: {}, sessionExpiredAndRecreated: true });

    expect(await readSandboxCommandStatus(provider, 'cmd-1')).toEqual({
      observation: { notFound: true, running: false },
      status: 'ok',
    });
  });

  it('reports a failed read', async () => {
    const provider = sandbox(true, { error: { message: 'task not found' }, success: false });

    expect(await readSandboxCommandStatus(provider, 'cmd-1')).toEqual({
      error: 'task not found',
      status: 'failed',
    });
  });
});
