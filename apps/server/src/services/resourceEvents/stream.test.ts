// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));

const { publishResourceEvent } = await import('./index');
const { createResourceEventStream, isResourceEventsReliable } = await import('./stream');

const readUntil = async (
  reader: ReadableStreamDefaultReader<string>,
  done: (text: string) => boolean,
) => {
  let text = '';
  while (!done(text)) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    text += value;
  }
  return text;
};

describe('createResourceEventStream', () => {
  it('says the stream is unreliable without Redis', () => {
    expect(isResourceEventsReliable()).toBe(false);
  });

  it('opens with a ready event carrying reliability, then forwards the resource events', async () => {
    const ac = new AbortController();
    const ref = { id: 'doc-1', type: 'document' as const };
    const reader = createResourceEventStream({ ref, signal: ac.signal }).getReader();

    const opening = await readUntil(reader, (t) => t.includes('event: ready'));
    expect(opening).toContain('"reliable":false');

    await vi.waitFor(async () => {
      await publishResourceEvent(ref, { actorId: 'u2', type: 'doc.updated' });
      const text = await Promise.race([
        readUntil(reader, (t) => t.includes('doc.updated')),
        new Promise<string>((resolve) => setTimeout(() => resolve(''), 50)),
      ]);
      expect(text).toContain('event: doc.updated');
    });
    ac.abort();
  });

  it('closes when the access re-check fails', async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const stillAllowed = vi.fn(async () => false);
    const reader = createResourceEventStream({
      heartbeatMs: 1000,
      ref: { id: 't-1', type: 'topic' },
      signal: ac.signal,
      stillAllowed,
    }).getReader();
    await reader.read();
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    await expect(readUntil(reader, () => false)).resolves.not.toContain('heartbeat');
    expect(stillAllowed).toHaveBeenCalledTimes(1);
  });
});
