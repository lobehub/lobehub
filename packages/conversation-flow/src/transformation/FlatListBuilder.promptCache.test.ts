import { expect, it } from 'vitest';

import { inputs } from '../__tests__/fixtures/inputs';
import { parse } from '../parse';

it('keeps each prompt cache lifetime on the assistant step that requested it', () => {
  const [user, call, tool, answer] = inputs.assistantChainWithFollowup;
  const { flatList } = parse([
    user,
    { ...call, metadata: { promptCache: { requestStartedAt: 1500, ttlSeconds: 300 } } },
    tool,
    {
      ...answer,
      model: 'claude-sonnet-5-5',
      provider: 'anthropic',
      metadata: { collapsed: true, promptCache: { requestStartedAt: 3500, ttlSeconds: 3600 } },
    },
  ]);

  const group = flatList.find((message) => message.role === 'assistantGroup');
  expect(group?.children?.map((block) => block.metadata)).toStrictEqual([
    { collapsed: true, promptCache: { requestStartedAt: 1500, ttlSeconds: 300 } },
    { promptCache: { requestStartedAt: 3500, ttlSeconds: 3600 } },
  ]);
  expect(group?.children?.at(-1)).toMatchObject({
    model: 'claude-sonnet-5-5',
    provider: 'anthropic',
  });
  expect(group?.metadata).toStrictEqual({
    collapsed: true,
    promptCache: { requestStartedAt: 3500, ttlSeconds: 3600 },
  });
});

it('keeps an untimed write estimate with its own model and preserves the last recorded timing', () => {
  const [user, call, tool, answer] = inputs.assistantChainWithFollowup;
  const promptCache = { requestStartedAt: 1500, ttlSeconds: 300 };
  const { flatList } = parse([
    user,
    { ...call, metadata: { promptCache } },
    tool,
    {
      ...answer,
      model: 'claude-sonnet-5-5',
      provider: 'anthropic',
      metadata: { promptCacheEstimate: '1h' },
    },
  ]);

  const group = flatList.find((message) => message.role === 'assistantGroup');
  expect(group?.metadata).toStrictEqual({ promptCache });
  expect(group?.children?.map((block) => block.metadata)).toStrictEqual([
    { promptCache },
    { promptCacheEstimate: '1h' },
  ]);
  expect(group?.children?.at(-1)).toMatchObject({
    model: 'claude-sonnet-5-5',
    provider: 'anthropic',
  });
});
