import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerAgentCommand } from './agent';

const { mockTrpcClient } = vi.hoisted(() => ({
  mockTrpcClient: { agent: { updateAgentConfig: { mutate: vi.fn() } } },
}));

vi.mock('../api/client', () => ({ getTrpcClient: async () => mockTrpcClient }));

describe('agent edit --speaking-style', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mockTrpcClient.agent.updateAgentConfig.mutate.mockReset().mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const edit = async (style: string) => {
    const program = new Command();
    program.exitOverride();
    registerAgentCommand(program);
    await program.parseAsync(['node', 'test', 'agent', 'edit', 'a1', '--speaking-style', style]);
  };

  it.each([
    ['sets how the agent talks', ' Dry humour ', 'Dry humour'],
    ['removes it with an empty string', '', ''],
  ])('%s', async (_name, style, saved) => {
    await edit(style);

    expect(mockTrpcClient.agent.updateAgentConfig.mutate).toHaveBeenCalledExactlyOnceWith({
      agentId: 'a1',
      value: { chatConfig: { speakingStyle: saved } },
    });
  });
});
