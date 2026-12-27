import type { UIChatMessage } from '@lobechat/types';
import type { Pricing } from 'model-bank';
import { describe, expect, it } from 'vitest';

import {
  collectDisplayedMessageIds,
  estimateNextReplyCost,
  getCacheBreakReason,
  getPromptCacheSnapshot,
  isIdleCacheNoticeworthy,
  MAX_TOOLS_BASELINES,
  recordToolsBaseline,
  toChatConfigToolsEntries,
  toToolsKey,
} from './promptCacheState';

const sonnetPricing: Pricing = {
  units: [
    { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
    { name: 'textInput_cacheRead', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
    { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
    {
      lookup: { prices: { '1h': 6, '5m': 3.75 }, pricingParams: ['ttl'] },
      name: 'textInput_cacheWrite',
      strategy: 'lookup',
      unit: 'millionTokens',
    },
  ],
};

const message = (overrides: Partial<UIChatMessage>): UIChatMessage =>
  ({
    content: '',
    createdAt: 0,
    id: 'msg',
    role: 'user',
    updatedAt: 0,
    ...overrides,
  }) as UIChatMessage;

const cachedReply = (overrides: Partial<UIChatMessage> = {}) =>
  message({
    id: 'reply',
    metadata: { promptCache: { requestStartedAt: 1_000, ttlSeconds: 300 } },
    model: 'claude-sonnet',
    provider: 'anthropic',
    role: 'assistant',
    usage: { totalInputTokens: 180_000, totalOutputTokens: 2_000 },
    ...overrides,
  });

/** Every message is on the shown branch. */
const allIds = (messages: UIChatMessage[]) => new Set(messages.map((m) => m.id));

describe('getPromptCacheSnapshot', () => {
  it('reads the cache lifetime of the latest reply', () => {
    const messages = [message({ id: 'q' }), cachedReply()];

    expect(getPromptCacheSnapshot(messages, allIds(messages))).toEqual({
      contextTokens: 182_000,
      expiresAt: 301_000,
      inputTokens: 180_000,
      messageId: 'reply',
      model: 'claude-sonnet',
      provider: 'anthropic',
      ttlSeconds: 300,
    });
  });

  it('skips the user and usage-less messages a failed run left after the reply', () => {
    const messages = [
      cachedReply(),
      message({ id: 'retry' }),
      message({ id: 'failed', role: 'assistant' }),
    ];
    const snapshot = getPromptCacheSnapshot(messages, allIds(messages));

    expect(snapshot?.messageId).toBe('reply');
  });

  it('guesses no lifetime when the latest reply did not ask for caching', () => {
    const older = cachedReply({ id: 'older' });
    const uncached = cachedReply({ id: 'uncached', metadata: {} });

    expect(getPromptCacheSnapshot([older, uncached], allIds([older, uncached]))).toEqual({
      contextTokens: 182_000,
      inputTokens: 180_000,
      messageId: 'uncached',
      model: 'claude-sonnet',
      provider: 'anthropic',
    });
  });

  it('reads the branch the user switched to, not a newer reply on a hidden branch', () => {
    // Regenerating left a long reply on another branch; the user switched back to the short one.
    const shown = cachedReply({ id: 'shown', usage: { totalInputTokens: 20_000 } });
    const hidden = cachedReply({
      id: 'hidden',
      model: 'gpt',
      usage: { totalInputTokens: 300_000 },
    });
    const displayed = [message({ id: 'q' }), shown];

    const snapshot = getPromptCacheSnapshot(
      [message({ id: 'q' }), shown, hidden],
      collectDisplayedMessageIds(displayed),
    );

    expect(snapshot).toMatchObject({ inputTokens: 20_000, messageId: 'shown' });
  });

  it('finds a reply folded into an assistant group row', () => {
    const reply = cachedReply({ id: 'block-2' });
    const group = message({
      children: [{ id: 'block-1' }, { id: 'block-2' }] as UIChatMessage['children'],
      id: 'block-1',
      role: 'assistantGroup',
    });

    expect(getPromptCacheSnapshot([reply], collectDisplayedMessageIds([group]))?.messageId).toBe(
      'block-2',
    );
  });
});

describe('estimateNextReplyCost', () => {
  it('prices an expired cache as a full cache write and a warm one as a cache read', () => {
    const snapshot = getPromptCacheSnapshot([cachedReply()], new Set(['reply']))!;
    const cost = estimateNextReplyCost(snapshot, sonnetPricing, 0)!;

    // cold: 182k × $3.75/M; warm: 180k × $0.3/M + 2k × $3.75/M
    expect(cost.coldCost).toBeCloseTo(0.6825, 6);
    expect(cost.warmCost).toBeCloseTo(0.054 + 0.0075, 6);
  });

  it('prices a reply without a recorded lifetime at the 5-minute cache write', () => {
    const snapshot = getPromptCacheSnapshot([cachedReply({ metadata: {} })], new Set(['reply']))!;
    const cost = estimateNextReplyCost(snapshot, sonnetPricing, 0)!;

    expect(cost.coldCost).toBeCloseTo(0.6825, 6);
  });

  it('prices a switched-to model at its default write, not the old reply lifetime', () => {
    const hourLong = cachedReply({
      metadata: { promptCache: { requestStartedAt: 1_000, ttlSeconds: 3600 } },
    });
    const snapshot = getPromptCacheSnapshot([hourLong], new Set(['reply']))!;

    // same model: 182k × $6/M at the 1-hour write; switched: the 5-minute write
    expect(estimateNextReplyCost(snapshot, sonnetPricing, 0)!.coldCost).toBeCloseTo(1.092, 6);
    expect(
      estimateNextReplyCost(snapshot, sonnetPricing, 0, { modelChanged: true })!.coldCost,
    ).toBeCloseTo(0.6825, 6);
  });

  it('returns undefined for a model without a price', () => {
    const snapshot = getPromptCacheSnapshot([cachedReply()], new Set(['reply']))!;

    expect(estimateNextReplyCost(snapshot, undefined)).toBeUndefined();
  });
});

describe('getCacheBreakReason', () => {
  const cached = getPromptCacheSnapshot([cachedReply()], new Set(['reply']))!;
  const uncached = getPromptCacheSnapshot([cachedReply({ metadata: {} })], new Set(['reply']))!;
  const sameModel = { model: 'claude-sonnet', provider: 'anthropic' };
  // The cache recorded on `cachedReply` expires at 301_000.
  const warm = 100_000;
  const idle = 400_000;

  it('keeps quiet while the cache is warm and nothing changed', () => {
    expect(
      getCacheBreakReason({ ...sameModel, now: warm, snapshot: cached, toolsChanged: false }),
    ).toBeUndefined();
  });

  it('reports an expired cache once its lifetime passed', () => {
    expect(
      getCacheBreakReason({ ...sameModel, now: idle, snapshot: cached, toolsChanged: false }),
    ).toBe('expired');
  });

  it('reports a model switch even when the reply recorded no cache lifetime', () => {
    // The reported case: a Gemini topic without recorded lifetimes switched to another model.
    expect(
      getCacheBreakReason({
        model: 'gemini-4-argon',
        now: warm,
        provider: 'lobehub',
        snapshot: { ...uncached, model: 'gemini-4-carbon', provider: 'lobehub' },
        toolsChanged: false,
      }),
    ).toBe('modelChanged');
  });

  it('reports a provider switch of the same model', () => {
    expect(
      getCacheBreakReason({
        model: 'claude-sonnet',
        now: warm,
        provider: 'bedrock',
        snapshot: cached,
        toolsChanged: false,
      }),
    ).toBe('modelChanged');
  });

  it('reports changed tools while the cache would otherwise still be warm', () => {
    expect(
      getCacheBreakReason({ ...sameModel, now: warm, snapshot: cached, toolsChanged: true }),
    ).toBe('toolsChanged');
  });

  it('says nothing about tools or idling when the reply recorded no cache lifetime', () => {
    expect(
      getCacheBreakReason({ ...sameModel, now: idle, snapshot: uncached, toolsChanged: true }),
    ).toBeUndefined();
  });

  it('cannot tell a switch when the reply or the composer has no model', () => {
    expect(
      getCacheBreakReason({
        model: 'gpt-5',
        now: warm,
        provider: 'openai',
        snapshot: { ...uncached, model: undefined },
        toolsChanged: false,
      }),
    ).toBeUndefined();
  });
});

describe('toToolsKey', () => {
  it('ignores the order of tool ids', () => {
    expect(toToolsKey(['web-search', 'memory'])).toBe(toToolsKey(['memory', 'web-search']));
    expect(toToolsKey(['memory'])).not.toBe(toToolsKey(['memory', 'web-search']));
  });
});

describe('toChatConfigToolsEntries', () => {
  const keyOf = (chatConfig: Parameters<typeof toChatConfigToolsEntries>[0]) =>
    toToolsKey(['lobe-web-browsing:auto', ...toChatConfigToolsEntries(chatConfig)]);

  it('changes the tools key when web browsing or memory is switched off in chatConfig', () => {
    const before = keyOf({ memory: { enabled: true }, searchMode: 'auto' });

    expect(keyOf({ memory: { enabled: true }, searchMode: 'off' })).not.toBe(before);
    expect(keyOf({ memory: { enabled: false }, searchMode: 'auto' })).not.toBe(before);
    expect(keyOf({ memory: { enabled: true }, searchMode: 'auto' })).toBe(before);
  });

  it('treats an option already in effect as no change', () => {
    expect(keyOf({ searchMode: 'auto' })).toBe(keyOf({}));
    expect(keyOf({ memory: { enabled: false } })).toBe(keyOf({}));
    expect(keyOf({ toolMode: 'agent' })).toBe(keyOf({}));
  });

  it('normalizes legacy toolMode=chat while changing the tools key for custom tool mode', () => {
    expect(keyOf({ toolMode: 'chat' })).toBe(keyOf({}));
    expect(keyOf({ toolMode: 'custom' })).not.toBe(keyOf({}));
  });
});

describe('recordToolsBaseline', () => {
  it('keeps the tools a reply used after visiting another topic and editing the tools there', () => {
    // Topic A's reply was sent with tools X.
    let baselines = recordToolsBaseline({}, 'reply-a', 'X');
    // The shared store then sees topic B's reply, and the user edits the agent's tools to Y.
    baselines = recordToolsBaseline(baselines, 'reply-b', 'X');
    // Back in topic A, the edited tools must not replace what reply A was sent with.
    baselines = recordToolsBaseline(baselines, 'reply-a', 'Y');

    expect(baselines['reply-a']).toBe('X');
  });

  it('returns the same object when the reply is already recorded', () => {
    const baselines = recordToolsBaseline({}, 'reply', 'X');

    expect(recordToolsBaseline(baselines, 'reply', 'Y')).toBe(baselines);
  });

  it('forgets the oldest replies beyond the limit', () => {
    let baselines: Readonly<Record<string, string>> = {};
    for (let i = 0; i <= MAX_TOOLS_BASELINES; i++) {
      baselines = recordToolsBaseline(baselines, `reply-${i}`, 'X');
    }

    expect(Object.keys(baselines)).toHaveLength(MAX_TOOLS_BASELINES);
    expect(baselines['reply-0']).toBeUndefined();
    expect(baselines[`reply-${MAX_TOOLS_BASELINES}`]).toBe('X');
  });
});

describe('isIdleCacheNoticeworthy', () => {
  const snapshot = getPromptCacheSnapshot([cachedReply()], new Set(['reply']))!;

  it('shows once re-reading costs at least $0.25 more and the context fills 20% of the window', () => {
    expect(isIdleCacheNoticeworthy(snapshot, { coldCost: 0.7, warmCost: 0.1 }, 200_000)).toBe(true);
  });

  it('stays quiet when the re-read costs only cents more', () => {
    expect(isIdleCacheNoticeworthy(snapshot, { coldCost: 0.3, warmCost: 0.1 }, 200_000)).toBe(
      false,
    );
  });

  it('stays quiet when the conversation fills a small part of a large window', () => {
    expect(isIdleCacheNoticeworthy(snapshot, { coldCost: 3, warmCost: 0.3 }, 1_000_000)).toBe(
      false,
    );
  });

  it("stays quiet when the model's card states no context window", () => {
    expect(isIdleCacheNoticeworthy(snapshot, { coldCost: 3, warmCost: 0.3 })).toBe(false);
  });
});
