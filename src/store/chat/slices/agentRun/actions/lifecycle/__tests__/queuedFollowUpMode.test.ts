import { describe, expect, it } from 'vitest';

import type { QueuedMessage } from '@/store/chat/slices/operation/types';

import { queueWaitsForRunEnd } from '../queuedFollowUpMode';

const message = (extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  content: 'a',
  createdAt: 1,
  id: 'a',
  interruptMode: 'soft',
  ...extra,
});

describe('queueWaitsForRunEnd', () => {
  it('follows the setting, unless a message was sent the other way', () => {
    expect(queueWaitsForRunEnd([], 'queue')).toBe(false);
    expect(queueWaitsForRunEnd([message()], 'steer')).toBe(false);
    expect(queueWaitsForRunEnd([message()], 'queue')).toBe(true);
    expect(queueWaitsForRunEnd([message(), message({ followUpMode: 'queue' })], 'steer')).toBe(
      true,
    );
    expect(queueWaitsForRunEnd([message({ followUpMode: 'steer' })], 'queue')).toBe(false);
  });

  it('does not count a message the run already took', () => {
    const taken = message({
      followUpMode: 'queue',
      serverDelivering: true,
      serverDelivery: 'server',
    });
    expect(queueWaitsForRunEnd([taken], 'steer')).toBe(false);
  });
});
