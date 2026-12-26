import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDeviceSecretCommand } from './deviceSecret';

const { channel, session } = vi.hoisted(() => ({
  channel: { requestDeviceSecret: vi.fn(), typeDeviceSecret: vi.fn() },
  session: { deviceId: undefined as string | undefined },
}));
vi.mock('../api/channel', () => ({
  getChannelApi: async () => ({
    requestDeviceSecret: { mutate: channel.requestDeviceSecret },
    typeDeviceSecret: { mutate: channel.typeDeviceSecret },
  }),
}));
vi.mock('../device/sessionDevice', () => ({
  readSessionDevice: () => (session.deviceId ? { deviceId: session.deviceId } : undefined),
}));

const run = (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerDeviceSecretCommand(program.command('device'));
  return program.parseAsync(['node', 'lh', 'device', 'secret', ...args]);
};

let exit: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  channel.requestDeviceSecret.mockReset().mockResolvedValue({
    expiresAt: 1,
    messageId: 'msg',
    requestId: 'req',
  });
  channel.typeDeviceSecret.mockReset().mockResolvedValue({ message: 'Typed', ok: true });
  session.deviceId = 'dev_remembered';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});
afterEach(() => vi.restoreAllMocks());

describe('lh device secret ask', () => {
  it('asks for a terminal prompt on the device this conversation remembers', async () => {
    await run('ask', '--label', 'sudo password', '--terminal', 'term_1', '--request-key', 'k');
    expect(channel.requestDeviceSecret).toHaveBeenCalledWith({
      deviceId: 'dev_remembered',
      label: 'sudo password',
      reason: undefined,
      requestKey: 'k',
      target: 'terminal',
      terminalId: 'term_1',
    });
  });

  it('asks for the focused password field on a named device', async () => {
    await run('ask', '--label', 'Login', '--field', '--device', 'dev_2', '--reason', 'Sign in');
    expect(channel.requestDeviceSecret).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev_2', reason: 'Sign in', target: 'secure-field' }),
    );
  });

  it('needs exactly one target and a device', async () => {
    await run('ask', '--label', 'x');
    await run('ask', '--label', 'x', '--field', '--terminal', 't');
    session.deviceId = undefined;
    await run('ask', '--label', 'x', '--field');
    expect(channel.requestDeviceSecret).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledTimes(3);
  });
});

describe('lh device secret type', () => {
  it('types by handle and reports a refusal as a failure', async () => {
    await run('type', 'secret://abc', '--terminal', 'term_1');
    expect(channel.typeDeviceSecret).toHaveBeenCalledWith({
      deviceId: 'dev_remembered',
      handle: 'secret://abc',
      terminalId: 'term_1',
    });
    expect(exit).not.toHaveBeenCalled();

    channel.typeDeviceSecret.mockResolvedValue({ message: 'Requested by another run', ok: false });
    await run('type', 'secret://abc');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
