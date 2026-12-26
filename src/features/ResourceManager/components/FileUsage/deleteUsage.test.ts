import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fileService } from '@/services/file';

import { summarizeDeleteUsage } from './deleteUsage';

vi.mock('@/services/file', () => ({ fileService: { countFileUsages: vi.fn() } }));

describe('summarizeDeleteUsage', () => {
  beforeEach(() => {
    vi.mocked(fileService.countFileUsages).mockReset();
  });

  it('adds up the places and counts the files still in use', async () => {
    vi.mocked(fileService.countFileUsages).mockResolvedValue({ a: 2, b: 3 });

    await expect(summarizeDeleteUsage(['a', 'b', 'c'])).resolves.toEqual({
      places: 5,
      usedFiles: 2,
    });
  });

  it('does not ask the server about an empty selection', async () => {
    await expect(summarizeDeleteUsage([])).resolves.toEqual({ places: 0, usedFiles: 0 });
    expect(fileService.countFileUsages).not.toHaveBeenCalled();
  });

  it('answers undefined when the lookup fails, so the delete can still be confirmed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fileService.countFileUsages).mockImplementation(async () => {
      throw new Error('offline');
    });

    await expect(summarizeDeleteUsage(['a'])).resolves.toBeUndefined();
  });
});
