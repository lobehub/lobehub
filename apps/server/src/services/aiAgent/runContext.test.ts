import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/redis', () => ({ redisService: { agentRunContext: { get } } }));

const { readRunAdditionalContexts } = await import('./runContext');

const fragment = (tag: string) =>
  ({ content: { text: tag, type: 'text' }, placement: 'virtual_tail', wrapper: { tag } }) as const;
const stored: Record<string, ReturnType<typeof fragment>[]> = {};

beforeEach(() => {
  for (const key of Object.keys(stored)) delete stored[key];
  get.mockReset().mockImplementation(async (id: string) => stored[id]);
});

describe('readRunAdditionalContexts', () => {
  it("prefers the run's own replacement", async () => {
    stored['op-2'] = [fragment('own')];
    stored['op-1'] = [fragment('source')];
    const state = {
      additionalContexts: [fragment('start')],
      origin: { continuation: { sourceOperationId: 'op-1' } },
    } as any;
    expect(await readRunAdditionalContexts('op-2', state)).toEqual([fragment('own')]);
  });

  it('falls back to the run a durable continuation continues', async () => {
    stored['op-1'] = [fragment('source')];
    const state = { origin: { continuation: { sourceOperationId: 'op-1' } } } as any;
    expect(await readRunAdditionalContexts('op-2', state)).toEqual([fragment('source')]);
  });

  it('then to what the run started with', async () => {
    expect(
      await readRunAdditionalContexts('op-2', { additionalContexts: [fragment('start')] } as any),
    ).toEqual([fragment('start')]);
    expect(await readRunAdditionalContexts('op-2', null)).toBeUndefined();
  });
});
