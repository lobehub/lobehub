import { describe, expect, it } from 'vitest';

import { resolveCompressionCacheSignal, resolveLatestRequestGapMs } from './compressionCache';

const NOW = 1_800_000_000_000;

describe('resolveCompressionCacheSignal', () => {
  it('uses the requested cache lifetime recorded on the latest assistant turn', () => {
    const messages = [
      { createdAt: NOW - 3_600_000, role: 'assistant' },
      { role: 'user' },
      {
        createdAt: NOW - 3_000_000,
        metadata: { promptCache: { requestStartedAt: NOW - 1_800_000, ttlSeconds: 3600 } },
        role: 'assistant',
      },
      { role: 'tool' },
    ];

    expect(resolveCompressionCacheSignal({ messages, now: NOW, provider: 'anthropic' })).toEqual({
      gapMs: 1_800_000,
      ttlMs: 3_600_000,
      warm: true,
    });
  });

  it('is cold once the recorded lifetime has passed', () => {
    const messages = [
      {
        metadata: { promptCache: { requestStartedAt: NOW - 301_000, ttlSeconds: 300 } },
        role: 'assistant',
      },
    ];

    expect(resolveCompressionCacheSignal({ messages, now: NOW }).warm).toBe(false);
  });

  it('falls back to the provider TTL and the turn time without cache metadata', () => {
    const recent = [{ createdAt: new Date(NOW - 60_000).toISOString(), role: 'assistant' }];
    const stale = [{ createdAt: NOW - 600_000, role: 'assistant' }];

    expect(
      resolveCompressionCacheSignal({ messages: recent, now: NOW, provider: 'openai' }),
    ).toEqual({ gapMs: 60_000, ttlMs: 300_000, warm: true });
    // DeepSeek's disk cache lives for an hour.
    expect(
      resolveCompressionCacheSignal({ messages: stale, now: NOW, provider: 'deepseek' }).warm,
    ).toBe(true);
    expect(
      resolveCompressionCacheSignal({ messages: stale, now: NOW, provider: 'anthropic' }).warm,
    ).toBe(false);
  });

  it('is cold when no assistant turn has cached anything yet', () => {
    expect(
      resolveCompressionCacheSignal({ messages: [{ role: 'user' }], now: NOW, provider: 'openai' }),
    ).toEqual({ ttlMs: 300_000, warm: false });
  });

  it('reads the folded tool-calling turn the server step context carries', () => {
    const messages = [
      { role: 'user' },
      {
        // Group rows keep the first member's time and the last recorded promptCache.
        createdAt: NOW - 3_600_000,
        metadata: { promptCache: { requestStartedAt: NOW - 120_000, ttlSeconds: 300 } },
        model: 'claude-opus',
        provider: 'anthropic',
        role: 'assistantGroup',
      },
      { role: 'user' },
    ];

    expect(
      resolveCompressionCacheSignal({
        messages,
        model: 'claude-opus',
        now: NOW,
        provider: 'anthropic',
      }),
    ).toEqual({ gapMs: 120_000, ttlMs: 300_000, warm: true });
    expect(
      resolveCompressionCacheSignal({
        messages: [{ ...messages[1], role: 'supervisor' }],
        now: NOW,
        provider: 'anthropic',
      }).warm,
    ).toBe(true);
  });

  it.each([
    ['assistantGroup', 'claude-sonnet-4-6', 'anthropic', false],
    ['supervisor', 'claude-haiku-4-5', 'bedrock', false],
    ['assistantGroup', 'claude-haiku-4-5', 'anthropic', true],
  ] as const)(
    'attributes a folded %s cache to its last recorded step on %s via %s',
    (role, model, provider, firstStillWarm) => {
      const first = { model: 'claude-haiku-4-5', provider: 'anthropic' };
      const metadata = { promptCache: { requestStartedAt: NOW - 900_000, ttlSeconds: 3600 } };
      const messages = [
        {
          ...first,
          children: [
            {
              ...first,
              metadata: { promptCache: { requestStartedAt: NOW - 960_000, ttlSeconds: 300 } },
            },
            { metadata, model, provider },
            { createdAt: NOW - 60_000 },
            { council: [{ ...first }], id: 'council' },
          ],
          metadata,
          role,
        },
      ];

      expect(resolveCompressionCacheSignal({ ...first, messages, now: NOW }).warm).toBe(
        firstStillWarm,
      );
      expect(resolveCompressionCacheSignal({ messages, model, now: NOW, provider })).toEqual({
        gapMs: 900_000,
        ttlMs: 3_600_000,
        warm: true,
      });
    },
  );

  it('keeps group attribution when folded steps have no cache records', () => {
    const messages = [
      {
        children: [{ createdAt: NOW - 30_000, model: 'other', provider: 'openai' }],
        metadata: { promptCache: { requestStartedAt: NOW - 600_000, ttlSeconds: 3600 } },
        model: 'deepseek-chat',
        provider: 'deepseek',
        role: 'assistantGroup',
      },
    ];

    expect(
      resolveCompressionCacheSignal({
        messages,
        model: 'deepseek-chat',
        now: NOW,
        provider: 'deepseek',
      }),
    ).toEqual({
      gapMs: 600_000,
      ttlMs: 3_600_000,
      warm: true,
    });
  });

  it('is cold when the latest turn was answered by another model or provider', () => {
    const messages = [
      {
        metadata: { promptCache: { requestStartedAt: NOW - 60_000, ttlSeconds: 300 } },
        model: 'claude-sonnet',
        provider: 'anthropic',
        role: 'assistant',
      },
    ];

    expect(
      resolveCompressionCacheSignal({
        messages,
        model: 'claude-opus',
        now: NOW,
        provider: 'anthropic',
      }).warm,
    ).toBe(false);
    expect(
      resolveCompressionCacheSignal({
        messages,
        model: 'claude-sonnet',
        now: NOW,
        provider: 'bedrock',
      }).warm,
    ).toBe(false);
    expect(
      resolveCompressionCacheSignal({
        messages,
        model: 'claude-sonnet',
        now: NOW,
        provider: 'anthropic',
      }).warm,
    ).toBe(true);
  });

  it('ignores the placeholder created for the interrupted request', () => {
    // A new turn crossing the threshold on its first call: the turn's own empty
    // assistant row is seconds old but no request has filled it yet.
    const messages = [
      {
        id: 'previous',
        metadata: { promptCache: { requestStartedAt: NOW - 360_000, ttlSeconds: 300 } },
        role: 'assistant',
      },
      { id: 'u-new', role: 'user' },
      { createdAt: NOW - 1000, id: 'placeholder', role: 'assistant' },
    ];

    expect(
      resolveCompressionCacheSignal({
        messages,
        now: NOW,
        pendingAssistantId: 'placeholder',
        provider: 'anthropic',
      }),
    ).toEqual({ gapMs: 360_000, ttlMs: 300_000, warm: false });
  });
});

describe('resolveLatestRequestGapMs', () => {
  const now = 10_000_000;
  const MINUTE = 60_000;

  it('measures from a later folded step when the group kept a stale promptCache', () => {
    // The group kept step 1's promptCache; step 2 hit no cache and recorded none.
    const group = {
      children: [{ createdAt: now - 10 * MINUTE }, { createdAt: now - MINUTE }],
      createdAt: now - 10 * MINUTE,
      id: 'g1',
      metadata: { promptCache: { requestStartedAt: now - 10 * MINUTE, ttlSeconds: 300 } },
      role: 'assistantGroup',
    };

    expect(resolveCompressionCacheSignal({ messages: [group], now }).warm).toBe(false);
    expect(resolveLatestRequestGapMs({ messages: [group], now })).toBe(MINUTE);
  });

  it('prefers a promptCache newer than the row time', () => {
    expect(
      resolveLatestRequestGapMs({
        messages: [
          {
            createdAt: now - 10 * MINUTE,
            id: 'a1',
            metadata: { promptCache: { requestStartedAt: now - 2 * MINUTE, ttlSeconds: 300 } },
            role: 'assistant',
          },
        ],
        now,
      }),
    ).toBe(2 * MINUTE);
  });

  it('is unknown without an earlier timestamped request', () => {
    expect(resolveLatestRequestGapMs({ messages: [], now })).toBeUndefined();
    expect(
      resolveLatestRequestGapMs({ messages: [{ id: 'a1', role: 'assistant' }], now }),
    ).toBeUndefined();
    expect(
      resolveLatestRequestGapMs({
        messages: [{ createdAt: now - MINUTE, id: 'p1', role: 'assistant' }],
        now,
        pendingAssistantId: 'p1',
      }),
    ).toBeUndefined();
  });
});
