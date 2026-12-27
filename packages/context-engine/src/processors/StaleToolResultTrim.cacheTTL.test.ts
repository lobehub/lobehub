import { describe, expect, it } from 'vitest';

import type { Message } from '../types';
import { promptCacheTurns } from '../utils/recordedCacheWindow';
import { cacheEconomicsForProvider, StaleToolResultTrimProcessor } from './StaleToolResultTrim';

const minute = 60_000;
const start = 1700000000000;
const target = { model: 'claude-sonnet-5-5', provider: 'anthropic' };

const history = (gap: number, ttlSeconds: number, model = target.model): Message[] => [
  ...['readFile', 'writeFile'].map((apiName) => ({
    content: apiName === 'readFile' ? 'x'.repeat(5000) : 'Written',
    plugin: { apiName, arguments: '{"path":"/a.ts"}', identifier: 'lobe-local-system' },
    pluginState: { path: '/a.ts' },
    role: 'tool',
  })),
  {
    content: 'z'.repeat(200_000),
    createdAt: start + minute,
    metadata: { promptCache: { requestStartedAt: start, ttlSeconds } },
    model,
    provider: target.provider,
    role: 'assistant',
  },
  { content: 'Next', createdAt: start + gap * minute, id: 'u', role: 'user' },
];

const trim = (messages: Message[], duration?: '5m' | '1h' | false, active = target) =>
  new StaleToolResultTrimProcessor({
    cacheTurns: promptCacheTurns(messages, active, duration),
    economics: cacheEconomicsForProvider(active.provider),
    keepRecentMessages: 0,
    minTotalToolChars: 0,
  }).process({
    initialState: { messages: [] },
    isAborted: false,
    messages,
    metadata: {},
  });

describe('prompt cache at a turn boundary', () => {
  it.each([
    [10, 3600, true],
    [10, 300, false],
    [60, 3600, true],
    [61, 3600, false],
  ] as const)('uses the prior request at +%i min with %i s TTL', async (gap, seconds, warm) => {
    const result = await trim(history(gap, seconds));
    expect(result.metadata.staleToolResultTrim?.cacheWarm).toBe(warm);
    expect(result.messages[0].content === 'x'.repeat(5000)).toBe(warm);
  });

  it.each([
    [3600, '5m', 1],
    [300, '1h', 0],
    [300, undefined, 1],
  ] as const)(
    'estimates rewrites independently of the prior %is read (override %s)',
    async (seconds, ttl, trimmed) => {
      const messages = history(2, seconds);
      // The saved span pays for a 5m rewrite but not a 1h rewrite.
      messages[2].content = 'z'.repeat(4700);
      const current = await trim(messages, ttl);
      expect(current.metadata.staleToolResultTrim?.trimmedMessages).toBe(trimmed);

      const replay = await trim(
        [
          ...messages,
          {
            content: 'replied',
            createdAt: start + 2 * minute,
            metadata: {
              promptCache: {
                requestStartedAt: start + 2 * minute,
                // Auto may be promoted after the context estimate was made.
                ...(ttl === '1h' && { explicitOneHour: true }),
                ttlSeconds: ttl === '5m' ? 300 : 3600,
              },
            },
            ...target,
            role: 'assistant',
          },
          { content: 'Later', createdAt: start + 80 * minute, id: 'later', role: 'user' },
        ],
        ttl === '1h' ? '5m' : '1h',
      );
      expect(replay.metadata.staleToolResultTrim?.carriedMessages ?? 0).toBe(trimmed);
    },
  );

  const haiku = { ...target, model: 'claude-haiku-5-5' };
  const later = { content: 'Later', createdAt: start + 90 * minute, id: 'later', role: 'user' };
  const metadata = { promptCache: { requestStartedAt: start + 15 * minute, ttlSeconds: 300 } };

  it.each([
    [target, haiku, 3600, 0],
    [haiku, target, 3600, 1],
    [target, { model: 'gpt-4', provider: 'openai' }, 3600, 0],
    [target, { model: 'deepseek-v4-pro', provider: 'deepseek' }, 300, 1],
  ] as const)(
    'replays the original trim on %o after a switch to %o (prior %is)',
    async (original, active, seconds, trimmed) => {
      const messages = history(15, seconds);
      // The read is worth rewriting at OpenAI prices but not on warm Claude.
      if (seconds === 3600) messages[2].content = 'z'.repeat(12_000);
      const initial = await trim(messages, '5m', original);
      expect(initial.metadata.staleToolResultTrim?.trimmedMessages).toBe(trimmed);

      const replay = await trim(
        [
          ...messages,
          {
            ...original,
            content: 'Reply',
            createdAt: start + 15 * minute,
            metadata,
            role: 'assistant',
          },
          later,
        ],
        undefined,
        active,
      );
      expect(replay.metadata.staleToolResultTrim?.carriedMessages).toBe(trimmed);
    },
  );

  it.each([
    {
      promptCache: {
        explicitOneHour: true,
        requestStartedAt: start + 2 * minute,
        ttlSeconds: 3600,
      },
    },
    { promptCacheEstimate: '1h' },
  ] as const)('keeps the first request across a mid-turn model switch with %o', async (stamp) => {
    const messages = history(2, 3600);
    messages[2].content = 'z'.repeat(4700);
    const active = [
      ...messages,
      { ...target, content: 'Calling tool', metadata: stamp, role: 'assistant' },
      { content: 'Done', role: 'tool' },
    ];
    const initial = await trim(messages, '1h');
    for (const policy of ['5m', false] as const) {
      const nextStep = await trim(active, policy, haiku);
      const reply = {
        ...haiku,
        content: 'Reply',
        metadata: policy ? metadata : undefined,
        role: 'assistant',
      };
      const replay = await trim([...active, reply, later], policy, haiku);

      expect([
        initial.metadata.staleToolResultTrim?.trimmedMessages,
        nextStep.metadata.staleToolResultTrim?.trimmedMessages,
        replay.metadata.staleToolResultTrim?.carriedMessages,
      ]).toEqual([0, 0, 0]);
    }
    expect(promptCacheTurns(active, target, false)?.get('u')?.writeOneHour).toBe(true);
    expect(promptCacheTurns(messages, target, false)?.has('u')).toBeFalsy();
  });

  it.each([
    [true, '5m', 1],
    [false, '5m', 1],
    [true, '1h', 0],
  ] as const)(
    'starts a new server turn for send now (timed reply %s, duration %s)',
    async (timed, duration, expected) => {
      const messages = history(2, 3600);
      messages[2].content = 'z'.repeat(4700);
      const active: Message[] = [
        ...messages,
        {
          ...target,
          content: 'Working',
          createdAt: start + 2 * minute,
          metadata: timed
            ? {
                promptCache: {
                  explicitOneHour: true,
                  requestStartedAt: start + 2 * minute,
                  ttlSeconds: 3600,
                },
              }
            : { promptCacheEstimate: '1h' },
          role: 'assistant',
        },
        {
          content: 'Send now',
          createdAt: start + 3 * minute,
          id: 'now',
          metadata: { steer: true, steerOperationId: null },
          role: 'user',
        },
      ];

      const next = await trim(active, duration);
      expect(next.metadata.staleToolResultTrim?.trimmedMessages).toBe(expected);
      const turns = promptCacheTurns(active, target, duration);
      expect(turns?.get('u')?.writeOneHour).toBe(true);
      expect(turns?.get('now')?.writeOneHour).toBe(duration === '1h');

      const reply = {
        ...target,
        content: 'Done',
        metadata: { promptCacheEstimate: duration },
        role: 'assistant',
      };
      const replay = await trim([...active, reply, later], false);
      expect(replay.metadata.staleToolResultTrim?.carriedMessages).toBe(expected);
    },
  );

  it.each([
    [{ steer: true, steerOperationId: 'running' }, '5m'],
    [{ steer: true }, '5m'],
    [{ steer: true, steerOperationId: null }, false],
  ] as const)(
    'keeps the current turn open for a joined steer %o (policy %s)',
    async (steer, policy) => {
      const [read, write] = history(2, 3600);
      const messages: Message[] = [
        { id: 'first', content: 'Start', role: 'user' },
        read,
        write,
        { id: 'joined', content: 'Also', role: 'user', metadata: steer },
      ];

      const current = await trim(messages, policy);
      expect(current.messages[1].content).toBe(read.content);
      expect(promptCacheTurns(messages, target, policy)?.has('joined')).toBeFalsy();
    },
  );

  it('keeps the current estimate for a placeholder without borrowing a later step', () => {
    const pending = [...history(2, 3600), { ...haiku, content: '', role: 'assistant' }];
    const messages = [...pending, { ...haiku, content: 'Later step', metadata, role: 'assistant' }];
    for (const rows of [pending, messages]) {
      expect(promptCacheTurns(rows, target, false)?.has('u')).toBeFalsy();
      expect(promptCacheTurns(rows, target, '1h')?.get('u')).toMatchObject({
        warm: true,
        writeOneHour: true,
      });
    }
    expect(promptCacheTurns([...messages, later], target, '1h')?.has('u')).toBe(false);
  });

  it('matches the prior last step to the first response, skipping display-only councils', () => {
    const council = { council: [{}] };
    const prior = {
      ...target,
      metadata: { promptCache: { requestStartedAt: start, ttlSeconds: 3600 } },
    };
    const turn = (first: Partial<typeof target & { metadata: typeof metadata }>) =>
      promptCacheTurns(
        [
          { ...haiku, children: [prior, council], createdAt: start, role: 'supervisor' },
          { createdAt: start + 15 * minute, id: 'u', role: 'user' },
          {
            ...target,
            children: [council, first, { ...haiku, metadata }],
            metadata,
            role: 'assistantGroup',
          },
          later,
        ],
        haiku,
      )?.get('u');

    expect(turn({ metadata })?.warm).toBe(true);
    expect(turn({ ...haiku, metadata })?.warm).toBe(false);
    expect(turn({ ...target, metadata, provider: 'bedrock' })?.warm).toBe(false);
    expect(turn({ ...target })).toBeUndefined();
  });

  it.each([
    ['1h', 2, 4700, 0],
    ['5m', 15, 200_000, 0],
    ['5m', 2, 4700, 1],
  ] as const)(
    'replays a %s estimate at +%i min after a route completed without a cache timestamp',
    async (estimate, gap, length, expected) => {
      const messages = history(gap, 3600);
      messages[2].content = 'z'.repeat(length);
      const initial = await trim(messages, estimate);
      expect(initial.metadata.staleToolResultTrim?.trimmedMessages).toBe(expected);

      const after: Message[] = [
        ...messages,
        {
          ...target,
          content: 'Fallback completed',
          createdAt: start + gap * minute,
          metadata: { promptCacheEstimate: estimate },
          role: 'assistant',
        },
        later,
      ];
      const replay = await trim(after, estimate === '1h' ? '5m' : '1h');
      expect(replay.metadata.staleToolResultTrim?.carriedMessages).toBe(expected);
      // The prior estimate must not imply a cache hit for the next prompt.
      expect(promptCacheTurns(after, target, '1h')?.get('later')?.warm).toBeUndefined();
    },
  );

  it('does not reuse another provider’s cache even inside five minutes', async () => {
    const result = await trim(history(2, 3600), undefined, { ...target, provider: 'bedrock' });
    expect(result.metadata.staleToolResultTrim?.cacheWarm).toBe(false);
  });

  it('does not extend the window for a different model', async () => {
    const result = await trim(history(10, 3600, 'another-model'));
    expect(result.metadata.staleToolResultTrim?.trimmedMessages).toBe(1);
  });
});
