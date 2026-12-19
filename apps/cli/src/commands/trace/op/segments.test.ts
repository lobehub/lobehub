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
