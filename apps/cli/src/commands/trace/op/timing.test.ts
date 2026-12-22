import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerOpTimingCommand } from './timing';

const mocks = vi.hoisted(() => ({ find: vi.fn(), timing: vi.fn() }));
vi.mock('../../../api/client', () => ({
  getTrpcClient: async () => ({
    agentTrace: {
      operationsByMessage: { query: mocks.find },
      getOperationTiming: { query: mocks.timing },
    },
  }),
}));

async function invoke(...args: string[]) {
  const program = new Command();
  registerOpTimingCommand(program);
  await program.parseAsync(['timing', ...args], { from: 'user' });
  return vi
    .mocked(console.log)
    .mock.calls.map((args) => args.join(' '))
    .join('\n');
}

const page = {
  operationId: 'op_a',
  engine: 'go-v1',
  status: 'done',
  acceptedAtMs: 1000,
  waitMs: 0,
  attempts: [],
};
const attempt = {
  attemptId: 'attempt',
  iterationNo: 2,
  epoch: 1,
  model: 'm',
  provider: 'p',
  status: 'done',
  reservedAtMs: 1010,
  timing: { providerSentAtMs: 1100, providerFirstOutputAtMs: 1293 },
};

describe('trace op timing', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.find.mockReset();
    mocks.timing.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('resolves a unique message and reads the complete long operation in pages', async () => {
    mocks.find.mockResolvedValue({ data: [{ operationId: page.operationId }] });
    mocks.timing.mockImplementation(async ({ offset, limit }) => ({
      data: {
        ...page,
        attempts: Array.from({ length: limit }, (_, i) => ({
          ...attempt,
          attemptId: 'a' + (offset + i),
        })),
        nextOffset: offset === 400 ? undefined : offset + limit,
      },
    }));
    const result = JSON.parse(await invoke('msg_one', '--json'));
    expect(result.attempts).toHaveLength(500);
    expect(result.attempts.at(-1).attemptId).toBe('a499');
    expect(result.clockNote).toMatch(/across clocks/);
    expect(mocks.find).toHaveBeenCalledWith({ messageId: 'msg_one' });
    expect(mocks.timing).toHaveBeenCalledTimes(5);
    expect(mocks.timing).toHaveBeenLastCalledWith({
      operationId: page.operationId,
      limit: 100,
      offset: 400,
    });
  });

  it('requires selection and validates the chosen operation before reading any timing', async () => {
    mocks.find.mockResolvedValue({ data: [{ operationId: 'op_b' }, { operationId: 'op_a' }] });
    await expect(invoke('msg_1')).rejects.toThrow(/--operation.*op_b.*op_a/);
    await expect(invoke('msg_1', '--operation', 'op_other')).rejects.toThrow(/does not match/);
    expect(mocks.timing).not.toHaveBeenCalled();
    mocks.timing.mockResolvedValue({ data: page });
    expect(JSON.parse(await invoke('msg_1', '--operation', 'op_a', '--json')).operationId).toBe(
      'op_a',
    );
  });

  it('never substitutes an arbitrary operation for an invisible message or a mismatched response', async () => {
    mocks.find.mockResolvedValue({ data: [] });
    await expect(invoke('msg_missing')).rejects.toThrow(/No visible/);
    await expect(invoke('op_a', '--operation', 'op_b')).rejects.toThrow(/must match/);
    expect(mocks.timing).not.toHaveBeenCalled();
    mocks.timing.mockResolvedValue({ data: { ...page, operationId: 'op_other' } });
    await expect(invoke('op_a')).rejects.toThrow(/Unexpected operation/);
  });

  it('refuses repeated rows and a non-advancing page', async () => {
    mocks.timing.mockResolvedValueOnce({ data: { ...page, attempts: [attempt], nextOffset: 0 } });
    await expect(invoke('op_a')).rejects.toThrow(/page offset/);
    mocks.timing.mockResolvedValue({ data: { ...page, attempts: [attempt], nextOffset: 1 } });
    await expect(invoke('op_a')).rejects.toThrow(/Repeated model/);
  });

  it('keeps zero, missing and reordered observations distinct and does not join clocks', async () => {
    mocks.timing.mockResolvedValue({
      data: {
        ...page,
        browser: {
          requestMs: 0,
          responseMs: 1,
          textMs: 5,
          paintMs: 3,
          terminalMs: 8,
          appliedMs: 10,
        },
        workerStartedAtMs: 1007,
        claimedAtMs: 1011,
        attempts: [{ ...attempt, model: 'm\n\u001B[0m' }],
      },
    });
    const result = await invoke('op_a');
    expect(mocks.find).not.toHaveBeenCalled();
    expect(result).toContain('Iteration 2, epoch 1');
    expect(result).toMatch(/Request started\s+0/);
    expect(result).toMatch(/Recorded wait: 0 ms/);
    expect(result).toMatch(/First provider output.*193/);
    expect(result.indexOf('Worker started')).toBeLessThan(result.indexOf('Claimed'));
    expect(result).not.toContain('m\n\u001B[0m');
    expect(result).not.toContain('Provider response headers');
    expect(result.indexOf('paint opportunity')).toBeLessThan(result.indexOf('First socket text'));
    expect(result).toContain('Do not subtract');
  });

  it('distinguishes leaving the page from applying the terminal state', async () => {
    mocks.timing.mockResolvedValue({
      data: { ...page, browser: { requestMs: 0, responseMs: 1, terminalMs: 8, exitMs: 230 } },
    });
    const result = await invoke('op_a');
    expect(result).toMatch(/Page left before terminal state applied\s+230/);
    expect(result).not.toContain('Terminal state applied');
  });

  it('renders legacy data without fictional browser or model timestamps', async () => {
    mocks.timing.mockResolvedValue({
      data: { ...page, engine: 'legacy', legacyStartedAtMs: 1080 },
    });
    const result = await invoke('op_a');
    expect(result).toContain('Legacy started');
    expect(result).toContain('No recorded model attempts');
    expect(result).not.toContain('BROWSER');
    expect(result).not.toContain('ADAPTER');
  });
});
