// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isLargeDocumentEnabled } from './largeDocumentGate';

const getFlags = vi.hoisted(() => vi.fn());
vi.mock('@/server/featureFlags', () => ({ getServerFeatureFlagsStateFromRuntimeConfig: getFlags }));

describe('isLargeDocumentEnabled', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('follows the large_document flag for the writer', async () => {
    getFlags.mockResolvedValue({ enableLargeDocument: true });
    await expect(isLargeDocumentEnabled('user-1')).resolves.toBe(true);
    expect(getFlags).toHaveBeenCalledWith('user-1');

    getFlags.mockResolvedValue({ enableLargeDocument: false });
    await expect(isLargeDocumentEnabled('user-2')).resolves.toBe(false);

    getFlags.mockResolvedValue({ enableLargeDocument: undefined });
    await expect(isLargeDocumentEnabled('user-3')).resolves.toBe(false);
  });

  it('evaluates the flag without a user when the writer is unknown', async () => {
    getFlags.mockResolvedValue({ enableLargeDocument: false });
    await expect(isLargeDocumentEnabled(null)).resolves.toBe(false);
    expect(getFlags).toHaveBeenCalledWith(undefined);
  });

  it('treats an unreadable flag as off instead of failing the write', async () => {
    getFlags.mockRejectedValue(new Error('redis down'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(isLargeDocumentEnabled('user-1')).resolves.toBe(false);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
