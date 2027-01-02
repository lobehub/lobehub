import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerTraceQueries } from './segments';

const mock = vi.hoisted(() => ({ find: vi.fn(), index: vi.fn(), step: vi.fn() }));
vi.mock('../../../api/client', () => ({
  getTrpcClient: async () => ({
    agentTrace: {
      operationsByMessage: { query: mock.find },
      getTraceIndex: { query: mock.index },
      getTraceStep: { query: mock.step },
    },
  }),
}));
afterEach(() => {
  vi.restoreAllMocks();
});
describe('trace queries', () => {
  it('shows the iteration independently of the logical trace step', async () => {
    const program = new Command();
    registerTraceQueries(program);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    mock.index.mockResolvedValueOnce({
      data: {
        version: 1,
        state: 'ready',
        covered: 1,
        items: [
          {
            stepIndex: 5,
            iterationNo: 3,
            stepType: 'call_tool',
            startedAt: new Date(11),
            completedAt: new Date(60),
          },
        ],
      },
    });
    await program.parseAsync(['index', 'op_test'], { from: 'user' });
    const output = log.mock.calls.flat().join(' ');
    expect(output).toContain('ITERATION');
    expect(output).toMatch(/5\D+3\D+call_tool\D+49/);
  });
  it('surfaces confirmed storage loss even when the operator pinned an older index', async () => {
    const program = new Command();
    registerTraceQueries(program);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    mock.index.mockResolvedValueOnce({
      data: { version: 1, state: 'incomplete', covered: 3, items: [], unavailableSteps: [0, 2] },
    });
    await program.parseAsync(['index', 'op_test', '--version', '1'], { from: 'user' });
    expect(log).toHaveBeenCalledWith('Unavailable trace steps: 0, 2');
  });
  it('passes an opaque message id and pins step pagination to a single publication', async () => {
    const call = async (...args: string[]) => {
      const program = new Command();
      registerTraceQueries(program);
      await program.parseAsync([...args, '--json'], { from: 'user' });
    };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mock.find.mockResolvedValue({ data: [] });
    mock.index.mockResolvedValue({ data: {} });
    mock.step.mockResolvedValue({ data: {} });
    await call('find', 'msg_test', '--topic', 'topic');
    expect(mock.find).toHaveBeenCalledWith({ messageId: 'msg_test', topicId: 'topic' });
    await call('index', 'op_test', '--version', '12', '--offset', '50', '--limit', '25');
    expect(mock.index).toHaveBeenCalledWith({
      limit: 25,
      offset: 50,
      operationId: 'op_test',
      version: 12,
    });
    await call('step', 'op_test', '16', '--version', '12', '--compare-to', '0');
    expect(mock.step).toHaveBeenCalledWith({
      compareTo: 0,
      operationId: 'op_test',
      stepIndex: 16,
      version: 12,
    });
  });
});
