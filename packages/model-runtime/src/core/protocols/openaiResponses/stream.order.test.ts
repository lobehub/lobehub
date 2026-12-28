import { describe, expect, it, vi } from 'vitest';

import { ABORT_CHUNK } from '../../streams/protocol';
import { createReadableStream, readStreamChunk } from '../../streams/utils';
import { OpenAIResponsesStream } from './stream';

const message = (id: string, ...parts: string[]) => ({
  content: parts.map((text) => ({ text, type: 'output_text' })),
  id,
  role: 'assistant',
  type: 'message',
});

const delta = (text: string, contentIndex: number, outputIndex = 0) => ({
  content_index: contentIndex,
  delta: text,
  item_id: 'msg_' + outputIndex,
  output_index: outputIndex,
  type: 'response.output_text.delta',
});

const completed = (...output: ReturnType<typeof message>[]) => ({
  response: { id: 'resp', output, status: 'completed' },
  type: 'response.completed',
});

const read = async (events: unknown[], expected: string) => {
  const onFinal = vi.fn();
  const onText = vi.fn();
  const stream = createReadableStream([
    { response: { id: 'resp', status: 'in_progress' }, type: 'response.created' },
    ...events,
  ]);
  const frames = await readStreamChunk(
    OpenAIResponsesStream(stream, { callbacks: { onFinal, onText } }),
  );
  expect(onFinal).toHaveBeenCalledWith(expect.objectContaining({ text: expected }));
  expect(onText.mock.calls.flat().join('')).toBe(expected);
  return frames.join('');
};

describe('Responses text ordering', () => {
  it('places a missing leading part before a streamed part in callbacks and SSE', async () => {
    const frames = await read(
      [delta('Second', 1), completed(message('msg_0', 'First', 'Second'))],
      'FirstSecond',
    );
    expect(frames).toMatch(/event: text\ndata: "First"[\s\S]*event: text\ndata: "Second"/);
  });

  it('fills an interior gap from item.done without repeating buffered deltas', async () => {
    const item = message('msg_0', 'First', 'Second', 'Third');
    await read(
      [
        delta('First', 0),
        delta('Th', 2),
        delta('ird', 2),
        { ...delta('', 2), text: 'Third', type: 'response.output_text.done' },
        { item, output_index: 0, type: 'response.output_item.done' },
        completed(item),
      ],
      'FirstSecondThird',
    );
  });

  it('keeps output order if a whole earlier message arrives only at completion', async () => {
    await read(
      [delta('Second', 0, 1), completed(message('msg_0', 'First'), message('msg_1', 'Second'))],
      'FirstSecond',
    );
  });

  it('does not skip an earlier message with an empty item snapshot', async () => {
    await read(
      [
        { item: message('msg_0'), output_index: 0, type: 'response.output_item.done' },
        delta('Second', 0, 1),
        completed(message('msg_0', 'First'), message('msg_1', 'Second')),
      ],
      'FirstSecond',
    );
  });

  it('streams contiguous text after reasoning before the provider finishes', async () => {
    const onText = vi.fn();
    const source = new TransformStream();
    const writer = source.writable.getWriter();
    const result = readStreamChunk(
      OpenAIResponsesStream(source.readable, { callbacks: { onText } }),
    );
    try {
      await writer.write({
        item: { id: 'rs', type: 'reasoning' },
        output_index: 0,
        type: 'response.output_item.done',
      });
      await writer.write(delta('Fir', 0, 1));
      await writer.write(delta('st', 0, 1));
      await vi.waitFor(() => expect(onText.mock.calls).toEqual([['Fir'], ['st']]));
    } finally {
      await writer.close();
      await result;
    }
  });

  it('waits for the completed response when item.done still has a gap', async () => {
    await read(
      [
        delta('Second', 1),
        { item: message('msg_0'), output_index: 0, type: 'response.output_item.done' },
        completed(message('msg_0', 'First', 'Second')),
      ],
      'FirstSecond',
    );
  });

  it('sends pending text before the abort event', async () => {
    const stream = createReadableStream([delta('Second', 1), ABORT_CHUNK]);
    const frames = await readStreamChunk(OpenAIResponsesStream(stream));
    expect(frames.join('')).toMatch(/event: text\ndata: "Second"[\s\S]*event: stop\ndata: "abort"/);
  });

  it('keeps available text when a sparse stream ends without a snapshot', async () => {
    await read([delta('Second', 1), delta('Third', 2)], 'SecondThird');
  });
});
