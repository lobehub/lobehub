import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { enqueueGlossaryLookup, invalidateGlossaryResolveCache } from './useGlossaryResolve';

const mockResolveNames = vi.fn();

vi.mock('@/services/userMemory/entity', () => ({
  memoryEntityService: {
    resolveNames: (...args: unknown[]) => mockResolveNames(...args),
  },
}));

describe('enqueueGlossaryLookup batching', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockResolveNames.mockReset();
    invalidateGlossaryResolveCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('batches concurrent lookups in the same scope into a single resolveNames request', async () => {
    mockResolveNames.mockResolvedValueOnce([
      { entities: [], input: 'OpenSandbox', normalized: 'opensandbox', status: 'not_found' },
      { entities: [], input: 'CRD', normalized: 'crd', status: 'not_found' },
    ]);

    enqueueGlossaryLookup('ws_1', 'OpenSandbox', false);
    enqueueGlossaryLookup('ws_1', 'opensandbox', false); // duplicate normalized -> deduped
    enqueueGlossaryLookup('ws_1', 'CRD', false);

    expect(mockResolveNames).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(20);

    expect(mockResolveNames).toHaveBeenCalledTimes(1);
    expect(mockResolveNames).toHaveBeenCalledWith({
      names: expect.arrayContaining(['CRD']),
      publicOnly: undefined,
    });
    expect(mockResolveNames.mock.calls[0][0].names).toHaveLength(2);
  });

  it('keeps publicOnly and default buckets isolated', async () => {
    mockResolveNames.mockResolvedValue([]);

    enqueueGlossaryLookup('ws_1', 'OpenSandbox', false);
    enqueueGlossaryLookup('ws_1', 'OpenSandbox', true);

    await vi.advanceTimersByTimeAsync(20);

    expect(mockResolveNames).toHaveBeenCalledTimes(2);
    expect(mockResolveNames).toHaveBeenCalledWith({
      names: ['OpenSandbox'],
      publicOnly: undefined,
    });
    expect(mockResolveNames).toHaveBeenCalledWith({ names: ['OpenSandbox'], publicOnly: true });
  });
});
