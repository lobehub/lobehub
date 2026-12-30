import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerVaultCommand } from './vault';

const requestCredential = vi.hoisted(() => vi.fn());
const topicRequestCredential = vi.hoisted(() => vi.fn());
vi.mock('../api/channel', () => ({
  getChannelApi: async () => ({ requestCredential: { mutate: requestCredential } }),
}));
vi.mock('../api/client', () => ({
  getTrpcClient: async () => ({ vault: { requestCredential: { mutate: topicRequestCredential } } }),
}));

/** A run token as `LOBEHUB_JWT` carries it; only the claims are read. */
const runToken = (capabilities: string[]) =>
  `h.${Buffer.from(JSON.stringify({ capabilities, purpose: 'hetero-operation' })).toString('base64url')}.s`;

const run = (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerVaultCommand(program);
  return program.parseAsync(['node', 'lh', ...args]);
};

beforeEach(() => {
  vi.unstubAllEnvs();
  requestCredential.mockReset().mockResolvedValue({ key: 'GITHUB_TOKEN', messageId: 'msg' });
  topicRequestCredential.mockReset().mockResolvedValue({
    availability: 'next-run',
    key: 'GITHUB_TOKEN',
    keys: ['GITHUB_TOKEN'],
    requestId: 'creq_1',
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('lh vault request', () => {
  it('posts the card for the variable', async () => {
    await run('vault', 'request', 'GITHUB_TOKEN', '--reason', 'Clone it', '--request-key', 'k');
    expect(requestCredential).toHaveBeenCalledWith({
      key: 'GITHUB_TOKEN',
      reason: 'Clone it',
      requestKey: 'k',
    });
  });

  it('puts several variables on one card', async () => {
    requestCredential.mockResolvedValue({
      key: 'S3_ACCESS_KEY_ID',
      keys: ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'],
      messageId: 'msg',
    });
    await run(
      'vault',
      'request',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
      'S3_ACCESS_KEY_ID',
      '--request-key',
      'k',
    );
    expect(requestCredential).toHaveBeenCalledWith({
      key: 'S3_ACCESS_KEY_ID',
      keys: ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'],
      reason: undefined,
      requestKey: 'k',
    });
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY'),
    );
  });

  it("posts the card in the run's own conversation when its token may ask there", async () => {
    vi.stubEnv('LOBEHUB_JWT', runToken(['caller:act', 'vault:request']));
    vi.stubEnv('LOBEHUB_ASSISTANT_MESSAGE_ID', 'msg_reply');
    await run('vault', 'request', 'GITHUB_TOKEN', '--reason', 'Clone it', '--request-key', 'k');

    expect(topicRequestCredential).toHaveBeenCalledWith({
      key: 'GITHUB_TOKEN',
      messageId: 'msg_reply',
      reason: 'Clone it',
      requestKey: 'k',
    });
    expect(requestCredential).not.toHaveBeenCalled();
    // The run that asks never gets it; the agent is told when it will.
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('This run cannot read it'));
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('from your next run in this conversation'),
    );
  });

  it("keeps a Channel run on the Channel's card", async () => {
    vi.stubEnv('LOBEHUB_JWT', runToken(['channel:read', 'channel:message']));
    await run('vault', 'request', 'GITHUB_TOKEN', '--request-key', 'k');

    expect(requestCredential).toHaveBeenCalled();
    expect(topicRequestCredential).not.toHaveBeenCalled();
  });

  it('no longer says it works only inside a Channel run', () => {
    const program = new Command();
    registerVaultCommand(program);
    const request = program.commands[0].commands.find((command) => command.name() === 'request')!;
    expect(request.description()).not.toContain('Channel');
    let help = '';
    request.configureOutput({ writeOut: (text) => (help += text) });
    request.outputHelp();
    expect(help).toContain('next run in this conversation');
  });
});
