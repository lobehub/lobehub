import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleReplaced } from './replaced';

const setup = (by?: 'failed-successor' | 'other' | 'successor') => {
  const context = {
    cleanup: vi.fn(),
    client: { reconnect: vi.fn(async () => {}) },
    error: vi.fn(),
    handover: by && { onReplaced: () => by },
    info: vi.fn(),
  };
  handleReplaced(context);
  return context;
};

describe('handleReplaced', () => {
  const exit = vi.fn();
  beforeEach(() => {
    exit.mockClear();
    vi.spyOn(process, 'exit').mockImplementation(exit as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exits cleanly when its own next daemon has the connection', () => {
    const { cleanup, error } = setup('successor');
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('connects again when the next daemon got the connection and failed', () => {
    const { cleanup, client } = setup('failed-successor');
    expect(client.reconnect).toHaveBeenCalledTimes(1);
    expect(cleanup).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it.each(['other', undefined] as const)('stops with an error for another connect (%s)', (by) => {
    const { client, error } = setup(by);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('took over'));
    expect(client.reconnect).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
