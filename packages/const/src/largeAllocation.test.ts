import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LARGE_ALLOCATION_EVENT,
  LARGE_ALLOCATION_WARN_BYTES,
  reportLargeAllocation,
} from './largeAllocation';

describe('reportLargeAllocation', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('stays silent below the threshold', () => {
    expect(reportLargeAllocation({ bytes: LARGE_ALLOCATION_WARN_BYTES - 1, op: 'test.op' })).toBe(
      false,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('writes one JSON line at the threshold', () => {
    expect(
      reportLargeAllocation({ bytes: LARGE_ALLOCATION_WARN_BYTES, limitBytes: 1e9, op: 'test.op' }),
    ).toBe(true);

    expect(warn).toHaveBeenCalledOnce();
    const line = JSON.parse(warn.mock.calls[0][0] as string);
    expect(line).toMatchObject({
      bytes: LARGE_ALLOCATION_WARN_BYTES,
      event: LARGE_ALLOCATION_EVENT,
      limitBytes: 1e9,
      op: 'test.op',
      rejected: false,
    });
    expect(line.heapUsedBytes).toBeGreaterThan(0);
    expect(line.rssBytes).toBeGreaterThan(0);
    expect(Array.isArray(line.callers)).toBe(true);
    expect(line.callers.length).toBeLessThanOrEqual(5);
    // Only these fields: no payload, no keys
    expect(Object.keys(line).sort()).toEqual(
      [
        'bytes',
        'callers',
        'event',
        'heapUsedBytes',
        'limitBytes',
        'op',
        'rejected',
        'rssBytes',
      ].sort(),
    );
  });

  it('always logs a refused allocation, even a small one', () => {
    reportLargeAllocation({ bytes: 10, limitBytes: 5, op: 'test.cap', rejected: true });

    const line = JSON.parse(warn.mock.calls[0][0] as string);
    expect(line).toMatchObject({ bytes: 10, limitBytes: 5, op: 'test.cap', rejected: true });
  });
});
