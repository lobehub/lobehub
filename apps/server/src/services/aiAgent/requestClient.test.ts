import { describe, expect, it, vi } from 'vitest';

import { operationClient, readOperationClient, readTaskClient } from './requestClient';

describe('operationClient', () => {
  it('reads the source recorded on an operation row', () => {
    expect(operationClient({ metadata: { client: 'lobot' } })).toBe('lobot');
  });

  it('is unset for a row without one, or with an unknown value', () => {
    expect(operationClient(undefined)).toBeUndefined();
    expect(operationClient({ metadata: null })).toBeUndefined();
    expect(operationClient({ metadata: {} })).toBeUndefined();
    expect(operationClient({ metadata: { client: 'evil' } })).toBeUndefined();
  });
});

describe('readOperationClient', () => {
  it('reads the source of the run an approval continues', async () => {
    const findById = vi.fn().mockResolvedValue({ metadata: { client: 'lobot' } });

    await expect(readOperationClient({ findById }, 'op-1')).resolves.toBe('lobot');
    expect(findById).toHaveBeenCalledWith('op-1');
  });

  it('leaves the source unset when the row cannot be read', async () => {
    const findById = vi.fn().mockRejectedValue(new Error('db down'));

    await expect(readOperationClient({ findById }, 'op-1')).resolves.toBeUndefined();
  });
});

describe('readTaskClient', () => {
  it('prefers the source recorded on the task', async () => {
    const findById = vi.fn();

    await expect(
      readTaskClient({ findById }, { client: 'lobot', origin: { operationId: 'op-1' } as any }),
    ).resolves.toBe('lobot');
    expect(findById).not.toHaveBeenCalled();
  });

  it('falls back to the source of the run that created the task', async () => {
    const findById = vi.fn().mockResolvedValue({ metadata: { client: 'lobot' } });

    await expect(
      readTaskClient({ findById }, { origin: { operationId: 'op-1' } as any }),
    ).resolves.toBe('lobot');
    expect(findById).toHaveBeenCalledWith('op-1');
  });

  it('is unset for a task with neither', async () => {
    await expect(readTaskClient({ findById: vi.fn() }, null)).resolves.toBeUndefined();
  });
});
