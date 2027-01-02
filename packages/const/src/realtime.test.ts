import { describe, expect, it } from 'vitest';

import { isRealtimeUserTopicName, REALTIME_USER_TOPICS } from './realtime';

describe('REALTIME_USER_TOPICS', () => {
  it('only registers names the gateway accepts', () => {
    for (const topic of Object.values(REALTIME_USER_TOPICS)) {
      expect(isRealtimeUserTopicName(topic), topic).toBe(true);
    }
  });

  it('registers each name once', () => {
    const names = Object.values(REALTIME_USER_TOPICS);
    expect(new Set(names).size).toBe(names.length);
  });

  it('rejects names the gateway would refuse', () => {
    expect(isRealtimeUserTopicName('Goals')).toBe(false);
    expect(isRealtimeUserTopicName('1goals')).toBe(false);
    expect(isRealtimeUserTopicName('')).toBe(false);
    expect(isRealtimeUserTopicName('a'.repeat(33))).toBe(false);
    expect(isRealtimeUserTopicName('a'.repeat(32))).toBe(true);
  });
});
