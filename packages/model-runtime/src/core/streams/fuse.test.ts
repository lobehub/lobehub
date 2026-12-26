import { describe, expect, it, vi } from 'vitest';

import type { ChatStreamCallbacks } from '../../types';
import { eventCallbacksStage, modelEventStage, sseEncoderStage } from './events';
import type { StreamStage } from './fuse';
import { fuseStages } from './fuse';
import {
  ABORT_CHUNK,
  convertIterableToStream,
  firstErrorStage,
  type StreamProtocolChunk,
  tokenSpeedStage,
} from './protocol';

type Assemble = (source: ReadableStream, stages: StreamStage[]) => ReadableStream;

const fused: Assemble = (source, stages) => source.pipeThrough(fuseStages(stages));
/** One `TransformStream` per stage: the reference behavior. */
const piped: Assemble = (source, stages) =>
  stages.reduce<ReadableStream>((s, stage) => s.pipeThrough(new TransformStream(stage)), source);

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const text = (data: string): StreamProtocolChunk => ({ data, id: 'a', type: 'text' });

const chatStages = (callbacks?: ChatStreamCallbacks, requireTerminalEvent = false) => {
  const streamStack = { id: 's' };
  return [
    firstErrorStage(undefined, 'openai'),
    tokenSpeedStage((chunk) => chunk, { inputStartAt: 0, streamStack }),
    modelEventStage((chunk) => chunk, streamStack, { requireTerminalEvent }),
    eventCallbacksStage(callbacks, { streamStack }),
    sseEncoderStage(),
  ];
};

/** Everything observable from outside: chunks, callbacks with their overlap, and the outcome. */
const observe = async (
  assemble: Assemble,
  source: () => AsyncIterable<any>,
  { requireTerminalEvent = false, slow = false } = {},
) => {
  const calls: string[] = [];
  const record = (name: string) => async (data?: unknown) => {
    calls.push(`> ${name} ${JSON.stringify(data)}`);
    if (slow) await tick(2);
    calls.push(`< ${name}`);
  };
  const callbacks: ChatStreamCallbacks = {
    onCompletion: record('completion'),
    onError: record('error'),
    onFinal: record('final'),
    onStart: record('start'),
    onText: record('text'),
    onThinking: record('thinking'),
    onToolsCalling: record('tools'),
    onUsage: record('usage'),
  };

  const chunks: string[] = [];
  const decoder = new TextDecoder();
  let failure: unknown;
  try {
    const stream = assemble(
      convertIterableToStream(source()),
      chatStages(callbacks, requireTerminalEvent),
    );
    for await (const chunk of stream as any) chunks.push(decoder.decode(chunk));
  } catch (error) {
    failure = error;
  }
  return { calls, chunks, failure };
};

const sources: Record<string, () => AsyncIterable<any>> = {
  'abort in the middle': async function* () {
    yield text('partial');
    yield ABORT_CHUNK;
  },
  'a normal answer': async function* () {
    yield { data: 'think', id: 'a', type: 'reasoning' };
    yield text('你好');
    yield [text('several'), text(' events'), text(' in one chunk')];
    yield {
      data: [
        { function: { arguments: '{"a":', name: 'search' }, id: 't', index: 0, type: 'function' },
      ],
      id: 'a',
      type: 'tool_calls',
    };
    yield {
      data: [{ function: { arguments: '1}' }, id: 't', index: 0, type: 'function' }],
      id: 'a',
      type: 'tool_calls',
    };
    yield { data: 'stop', id: 'a', type: 'stop' };
    yield { data: { totalOutputTokens: 9 }, id: 'a', type: 'usage' };
  },
  'an empty stream': async function* () {},
  'an upstream failure': async function* () {
    yield text('partial');
    throw new TypeError('terminated');
  },
};

describe('fuseStages', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1000);

  for (const [name, source] of Object.entries(sources)) {
    for (const slow of [false, true]) {
      it(`matches separate transform streams for ${name}${slow ? ' with slow callbacks' : ''}`, async () => {
        const options = { requireTerminalEvent: true, slow };
        const expected = await observe(piped, source, options);
        const actual = await observe(fused, source, options);

        // The failure payload carries the stack of the line that threw; both share it.
        expect(actual).toEqual(expected);
        expect(actual.failure).toBeUndefined();
        expect(actual.calls.at(-1)).toBe('< final');
      });
    }
  }

  it.each([
    ['a sync stage', () => chatStages().with(2, { transform: () => { throw new Error('boom'); } })], // prettier-ignore
    ['an async stage', () => chatStages().with(3, { transform: () => Promise.reject(new Error('boom')) })], // prettier-ignore
    ['flush', () => chatStages({ onFinal: () => Promise.reject(new Error('boom')) })],
    ['start', () => chatStages({ onStart: () => Promise.reject(new Error('boom')) })],
  ])('fails the stream when %s throws, and stops the source', async (_, stages) => {
    for (const assemble of [piped, fused]) {
      const cancelled = vi.fn();
      const source = new ReadableStream({
        cancel: cancelled,
        async pull(controller) {
          await tick();
          controller.enqueue(text('x'));
          if (_ === 'flush') controller.close();
        },
      });
      const reader = assemble(source, stages()).getReader();

      await expect(
        (async () => {
          while (!(await reader.read()).done);
        })(),
      ).rejects.toThrow('boom');
      await tick();
      expect(cancelled).toHaveBeenCalledTimes(_ === 'flush' ? 0 : 1);
    }
  });

  it('reports only the first failure when a pending callback rejects later', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const slowReject = { transform: async () => { await tick(2); throw new Error('late'); } }; // prettier-ignore
    let calls = 0;
    const stream = fused(convertIterableToStream(sources['a normal answer']()), [
      {
        transform: (chunk, output) => {
          output.enqueue(chunk);
          if (++calls === 1) throw new Error('first');
        },
      },
      slowReject,
    ]);

    await expect(stream.getReader().read()).rejects.toThrow('first');
    await tick(10);
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('cancels the source and fires no completion callback when the reader leaves', async () => {
    for (const assemble of [piped, fused]) {
      const onFinal = vi.fn();
      const returned = vi.fn();
      const source = async function* () {
        try {
          while (true) {
            await tick();
            yield text('x');
          }
        } finally {
          returned();
        }
      };
      const reader = assemble(
        convertIterableToStream(source()),
        chatStages({ onFinal }),
      ).getReader();

      await reader.read();
      await reader.cancel('client left');
      await tick(5);
      expect(returned).toHaveBeenCalledTimes(1);
      expect(onFinal).not.toHaveBeenCalled();
    }
  });

  it('pulls from the source only as fast as a slow callback allows', async () => {
    const pulled = { fused: 0, piped: 0 };
    for (const [name, assemble] of Object.entries({ fused, piped })) {
      const source = async function* () {
        while (true) {
          pulled[name as 'fused'] += 1;
          yield text('x');
        }
      };
      const never = () => new Promise<void>(() => {});
      const reader = assemble(
        convertIterableToStream(source()),
        chatStages({ onText: never }),
      ).getReader();

      for (let i = 0; i < 3; i++) await reader.read();
      void reader.read().catch(() => {});
      await tick(10);
    }

    expect(pulled.fused).toBeLessThanOrEqual(pulled.piped);
  });
});
