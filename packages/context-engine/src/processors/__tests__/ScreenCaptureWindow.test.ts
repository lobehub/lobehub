import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { ScreenCaptureWindowProcessor } from '../ScreenCaptureWindow';
import { trimStaleScreenCapture } from '../staleScreenCapture';
import { StaleToolResultTrimProcessor } from '../StaleToolResultTrim';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [] },
  isAborted: false,
  messages,
  metadata: {},
});

const capture = (n: number, overrides: Record<string, unknown> = {}) => ({
  content: `{"output":"/runs/${n}.webp"}`,
  id: `capture-${n}`,
  plugin: { apiName: 'screenshot', identifier: 'builtin-computer-use' },
  pluginState: {
    images: [{ mediaType: 'image/webp', url: `https://app/f/${n}.webp` }],
    output: { artifacts: [{ file_path: `/runs/${n}.webp` }] },
  },
  role: 'tool',
  tool_call_id: `call-${n}`,
  ...overrides,
});

const step = (n: number) => ({ content: `step ${n}`, id: `step-${n}`, role: 'assistant' });

/** One user turn followed by `count` steps, each ending in a capture. */
const run = (count: number) => [
  { content: 'open the settings', id: 'user', role: 'user' },
  ...Array.from({ length: count }, (_, i) => [step(i), capture(i)]).flat(),
];

const attached = (messages: any[]) =>
  messages.filter((m) => m.pluginState?.images?.length).map((m) => m.id);

const processWith = (messages: any[], config = {}) =>
  new ScreenCaptureWindowProcessor(config).process(createContext(messages));

describe('ScreenCaptureWindowProcessor', () => {
  it('leaves the history alone while captures fit in keep + batch - 1', async () => {
    for (const count of [0, 1, 2]) {
      const messages = run(count);
      const result = await processWith(messages);
      expect(result.messages).toEqual(messages);
    }
  });

  it('moves the cut only once every batch captures', async () => {
    const attachedFor = async (count: number) => attached((await processWith(run(count))).messages);

    // keep 1, batch 2: nothing trimmed until 3 captures, then 2 at once.
    expect(await attachedFor(2)).toEqual(['capture-0', 'capture-1']);
    expect(await attachedFor(3)).toEqual(['capture-2']);
    expect(await attachedFor(4)).toEqual(['capture-2', 'capture-3']);
    expect(await attachedFor(5)).toEqual(['capture-4']);
    expect(await attachedFor(6)).toEqual(['capture-4', 'capture-5']);
  });

  it('keeps one or two captures attached by default', async () => {
    for (let count = 0; count <= 20; count++) {
      const live = attached((await processWith(run(count))).messages).length;
      expect(live).toBeLessThanOrEqual(Math.min(count, 2));
      expect(live).toBeGreaterThanOrEqual(Math.min(count, 1));
    }
  });

  it('never trims a capture back in as captures are added', async () => {
    let trimmedBefore = new Set<string>();
    for (let count = 0; count <= 20; count++) {
      const { messages } = await processWith(run(count), {
        keepRecentCaptures: 2,
        trimBatchSize: 3,
      });
      const trimmed = new Set(
        messages
          .filter((m: any) => m.id.startsWith('capture-') && !m.pluginState.images)
          .map((m: any) => m.id),
      );
      for (const id of trimmedBefore) expect(trimmed.has(id)).toBe(true);
      const live = attached(messages).length;
      expect(live).toBeLessThanOrEqual(Math.min(count, 4));
      expect(live).toBeGreaterThanOrEqual(Math.min(count, 2));
      trimmedBefore = trimmed;
    }
  });

  it('trims captures of the running turn and drops their images', async () => {
    const result = await processWith(run(6));
    const first = result.messages[2];

    expect(first.content).toBe(trimStaleScreenCapture('builtin-computer-use', capture(0) as any));
    expect(first.content).toContain('still at /runs/0.webp');
    expect(first.pluginState.images).toBeUndefined();
    expect(first.pluginState.output).toEqual({ artifacts: [{ file_path: '/runs/0.webp' }] });
    expect(result.metadata.screenCaptureWindow).toEqual({
      attachedCaptures: 2,
      captures: 6,
      trimmedMessages: 4,
    });
  });

  it('leaves images of other tools alone and does not count them', async () => {
    const otherImage = {
      ...capture(99),
      id: 'other',
      plugin: { apiName: 'readMessages', identifier: 'lobe-message' },
    };
    const messages = [otherImage, ...run(2)];
    const result = await processWith(messages);

    expect(result.messages).toEqual(messages);
  });

  it('leaves error results alone and does not count them', async () => {
    const failed = (n: number) => capture(n, { pluginError: { message: 'denied' } });
    const messages = [failed(100), failed(101), ...run(2)];
    const result = await processWith(messages);

    expect(result.messages).toEqual(messages);
  });

  it('gives the same bytes on every run of the same history', async () => {
    const messages = run(13);
    const first = await processWith(messages);
    const second = await processWith(messages);
    const again = await processWith(first.messages);

    expect(JSON.stringify(second.messages)).toBe(JSON.stringify(first.messages));
    expect(JSON.stringify(again.messages)).toBe(JSON.stringify(first.messages));
    expect(again.metadata.screenCaptureWindow?.trimmedMessages).toBe(0);
  });

  it('keeps a capture the stale trim already trimmed as it is, and still counts it', async () => {
    const T0 = Date.parse('2026-12-20T08:00:00Z');
    const messages = [
      { content: 'first', id: 'u1', role: 'user' },
      ...Array.from({ length: 4 }, (_, i) => [step(i), capture(i)]).flat(),
      { content: 'done', createdAt: T0, id: 'prev', role: 'assistant' },
      { content: 'next', createdAt: T0 + 600_000, id: 'u2', role: 'user' },
      ...Array.from({ length: 2 }, (_, i) => [step(10 + i), capture(10 + i)]).flat(),
    ];

    const stale = await new StaleToolResultTrimProcessor({
      keepRecentMessages: 4,
      minTotalToolChars: 0,
    }).process(createContext(messages));
    const staleTrimmed = stale.messages.filter(
      (m: any) => m.id.startsWith('capture-') && !m.pluginState.images,
    );
    expect(staleTrimmed.length).toBeGreaterThan(0);

    const result = await new ScreenCaptureWindowProcessor().process(stale);
    for (const message of staleTrimmed) {
      expect(result.messages.find((m) => m.id === message.id)).toEqual(message);
    }
    // Six captures in all, so the window cut is the same as on the raw history.
    const direct = await processWith(messages);
    expect(JSON.stringify(result.messages)).toBe(JSON.stringify(direct.messages));
    expect(attached(result.messages)).toEqual(['capture-10', 'capture-11']);
  });

  it('does nothing when disabled', async () => {
    const messages = run(12);
    const result = await processWith(messages, { enabled: false });

    expect(result.messages).toBe(messages);
  });
});
