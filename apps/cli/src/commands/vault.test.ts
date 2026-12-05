import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerVaultCommand } from './vault';

const requestCredential = vi.hoisted(() => vi.fn());
vi.mock('../api/channel', () => ({ getChannelApi: async () => ({ requestCredential }) }));

const run = (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerVaultCommand(program);
  return program.parseAsync(['node', 'lh', ...args]);
};

beforeEach(() => {
  requestCredential.mockReset().mockResolvedValue({ key: 'GITHUB_TOKEN', messageId: 'msg' });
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
});
