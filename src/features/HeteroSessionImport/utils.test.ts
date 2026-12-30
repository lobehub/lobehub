import type { HeteroSessionDigest } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { deriveSessionStatus } from './utils';

const digest = {
  endAt: '2026-12-06T10:00:00Z',
  sessionId: 's1',
  source: 'claude-code',
} as HeteroSessionDigest;

describe('deriveSessionStatus', () => {
  it('treats an imported topic without a fingerprint as syncable (interrupted import)', () => {
    const status = { imported: [{ topicClientId: 'claude-code-session-s1' }], linked: [] };
    expect(deriveSessionStatus(digest, status as any)).toBe('syncable');
  });

  it('keeps a fully imported, unchanged session as imported', () => {
    const status = {
      imported: [{ sourceEndAt: '2026-12-06T10:00:00Z', topicClientId: 'claude-code-session-s1' }],
      linked: [],
    };
    expect(deriveSessionStatus(digest, status as any)).toBe('imported');
  });

  it('marks a grown session as syncable', () => {
    const status = {
      imported: [{ sourceEndAt: '2026-12-05T10:00:00Z', topicClientId: 'claude-code-session-s1' }],
      linked: [],
    };
    expect(deriveSessionStatus(digest, status as any)).toBe('syncable');
  });
});
