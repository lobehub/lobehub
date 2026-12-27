import { describe, expect, it } from 'vitest';

import { promptCacheTurns, recordedCacheWindow } from './recordedCacheWindow';

const target = { model: 'claude-sonnet-5-5', provider: 'anthropic' };
const request = {
  ...target,
  createdAt: 1000,
  metadata: { promptCache: { requestStartedAt: 2000, ttlSeconds: 3600 } },
  role: 'assistantGroup',
};

describe('recordedCacheWindow', () => {
  it('uses the request start even if the group started earlier or a tool finished later', () => {
    expect(recordedCacheWindow([request], 1, target)).toBe(3_601_000);
    expect(recordedCacheWindow([request, { createdAt: 5000, role: 'tool' }], 2, target)).toBe(
      3_597_000,
    );
  });
  it('uses the last step of a group without reviving the previous step', () => {
    const children = [{ metadata: request.metadata }, { metadata: {} }];
    const group = { ...request, children };
    expect(recordedCacheWindow([group], 1, target)).toBeUndefined();
    expect(recordedCacheWindow([{ ...group, children: children.slice(0, 1) }], 1, target)).toBe(
      3_601_000,
    );
  });
  it.each(['openai', 'custom'])('keeps the default for %s', (provider) => {
    expect(
      recordedCacheWindow([{ ...request, provider }], 1, { ...target, provider }),
    ).toBeUndefined();
  });
  it('does not reuse another provider, an earlier turn or a malformed timestamp', () => {
    expect(recordedCacheWindow([request], 1, { ...target, provider: 'bedrock' })).toBeUndefined();
    expect(
      recordedCacheWindow([request, { createdAt: 3000, role: 'user' }], 2, target),
    ).toBeUndefined();
    expect(
      recordedCacheWindow(
        [{ ...request, metadata: { promptCache: { requestStartedAt: NaN, ttlSeconds: 3600 } } }],
        1,
        target,
      ),
    ).toBeUndefined();
  });
});

describe('task callback cache turns', () => {
  const turnsFor = (content: string) =>
    promptCacheTurns(
      [
        request,
        { createdAt: 20_000, id: 'user', role: 'user' },
        {
          ...target,
          createdAt: 21_000,
          metadata: {
            promptCache: { explicitOneHour: true, requestStartedAt: 21_000, ttlSeconds: 3600 },
          },
          role: 'assistant',
        },
        { content, createdAt: 921_000, id: 'callback', role: 'taskCallback' },
      ],
      target,
      '5m',
    );

  it('replays the earlier user estimate and prices a task result as a new turn', () => {
    const turns = turnsFor('Task complete');
    expect(turns?.get('user')?.writeOneHour).toBe(true);
    expect(turns?.get('callback')).toMatchObject({ warm: true, writeOneHour: false });
  });

  it('ignores an empty display-only card', () => {
    const turns = turnsFor('   ');
    // A blank card leaves the original turn and its first recorded estimate in place.
    expect(turns?.get('user')?.writeOneHour).toBe(true);
    expect(turns?.has('callback')).toBe(false);
  });
});
