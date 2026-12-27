import { describe, expect, it } from 'vitest';

import { parseStorageBlock } from './storageBlock';

describe('parseStorageBlock', () => {
  it('gives each known reason the copy the user already sees when an upload is refused', () => {
    expect(parseStorageBlock('storage_block:upgrade_required')).toMatchObject({
      localeKey: 'upload.storageBlock.upgradeRequired',
      reason: 'upgrade_required',
    });
    expect(parseStorageBlock('Error: storage_block:no_payment_method')?.localeKey).toBe(
      'upload.storageBlock.noPaymentMethod',
    );
  });

  it('has advice but no copy for a reason it does not know', () => {
    for (const reason of ['a_later_reason', 'constructor']) {
      const block = parseStorageBlock(`storage_block:${reason}`);
      expect(block?.localeKey).toBeUndefined();
      expect(block?.advice).toContain('Settings');
    }
  });

  it('ignores any other error', () => {
    expect(parseStorageBlock('Provider unavailable')).toBeUndefined();
    expect(parseStorageBlock(undefined)).toBeUndefined();
  });
});
