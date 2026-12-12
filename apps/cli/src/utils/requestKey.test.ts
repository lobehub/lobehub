import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultRequestKey } from './requestKey';

const UUID = /^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

describe('defaultRequestKey', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('gives the same key when a run repeats the same command', () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-1');
    const first = defaultRequestKey('channel.post', { content: 'Hi', userId: 'u-1' });
    const again = defaultRequestKey('channel.post', {
      userId: 'u-1',
      content: 'Hi',
      threadId: undefined,
    });
    expect(first).toMatch(UUID);
    expect(again).toBe(first);
  });

  it('gives a new key for another message, target, command or run', () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-1');
    const base = defaultRequestKey('channel.post', { content: 'Hi', userId: 'u-1' });
    expect(defaultRequestKey('channel.post', { content: 'Hi!', userId: 'u-1' })).not.toBe(base);
    expect(defaultRequestKey('channel.post', { content: 'Hi', userId: 'u-2' })).not.toBe(base);
    expect(defaultRequestKey('channel.send', { content: 'Hi', userId: 'u-1' })).not.toBe(base);
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-2');
    expect(defaultRequestKey('channel.post', { content: 'Hi', userId: 'u-1' })).not.toBe(base);
  });

  it('gives a fresh key on each call outside a run', () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    const first = defaultRequestKey('channel.post', { content: 'Hi' });
    expect(first).toMatch(/^[\da-f-]{36}$/);
    expect(defaultRequestKey('channel.post', { content: 'Hi' })).not.toBe(first);
  });
});
