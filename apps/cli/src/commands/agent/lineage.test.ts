import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerAgentLineageCommand } from './lineage';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock('../../api/client', () => ({
  getTrpcClient: async () => ({ agent: { getAgentLineage: { query } } }),
}));

const node = (id: string, name: string | null, available = true) => ({
  available,
  avatar: null,
  createdAt: null,
  id,
  name,
  title: null,
});

describe('agent lineage', () => {
  let output: string[];

  beforeEach(() => {
    output = [];
    query.mockReset();
    vi.stubEnv('LOBEHUB_AGENT_ID', '');
    vi.spyOn(console, 'log').mockImplementation((line) => void output.push(String(line)));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const run = (...args: string[]) => {
    const program = new Command().exitOverride();
    registerAgentLineageCommand(program);
    return program.parseAsync(['node', 'test', 'lineage', ...args]);
  };

  it('shows the running agent its own creators, from the person down', async () => {
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_self');
    query.mockResolvedValue({
      agent: node('agt_self', 'Self'),
      ancestors: [node('agt_parent', 'Parent'), node('agt_gone', null, false)],
      children: [node('agt_child', 'Child')],
      createdIn: { operationId: 'op_1', topicId: 'tpc_1' },
      user: { id: 'user_1', name: 'Neko' },
    });

    await run();

    expect(query).toHaveBeenCalledWith({ agentId: 'agt_self' });
    const text = output.join('\n');
    const order = ['Neko', 'agt_gone', 'Parent', 'Self', 'op_1 · topic tpc_1', 'Child'];
    const positions = order.map((part) => text.indexOf(part));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(text).toContain('deleted, or not visible to you');
  });

  it('asks for an id outside an agent run', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);

    await run();

    expect(error).toHaveBeenCalledWith(expect.stringContaining('<agentId>'));
    expect(query).not.toHaveBeenCalled();
  });
});
