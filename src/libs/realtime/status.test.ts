import { describe, expect, it } from 'vitest';

import { combineRealtimeStatus, topicSources } from './status';

describe('combineRealtimeStatus', () => {
  it('is live only when every source is live', () => {
    expect(combineRealtimeStatus(['live', 'live'])).toBe('live');
    expect(combineRealtimeStatus(['live', 'connecting'])).toBe('connecting');
    expect(combineRealtimeStatus(['live', 'off'])).toBe('off');
  });

  it('prefers off over connecting, and treats no source as off', () => {
    expect(combineRealtimeStatus(['connecting', 'off'])).toBe('off');
    expect(combineRealtimeStatus([])).toBe('off');
  });
});

describe('topicSources', () => {
  it('names the gateway (run feed when a run topic is present) and each resource once', () => {
    expect(
      topicSources([
        { kind: 'user', topic: 'goals' },
        { kind: 'operation' },
        { id: 'd1', kind: 'resource', type: 'document' },
        { events: ['lock.changed'], id: 'd1', kind: 'resource', type: 'document' },
      ]),
    ).toEqual({ gateway: 'operation', resources: [{ id: 'd1', type: 'document' }] });
    expect(topicSources([{ kind: 'user', topic: 'goals' }])).toEqual({
      gateway: 'user',
      resources: [],
    });
    expect(topicSources([])).toEqual({ gateway: undefined, resources: [] });
  });
});
