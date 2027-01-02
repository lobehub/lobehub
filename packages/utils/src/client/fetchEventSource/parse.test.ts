// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { type EventSourceMessage, getBytes, getLines, getMessages } from './parse';

const collect = async (stream: string) => {
  const messages: EventSourceMessage[] = [];
  const onLine = getMessages(
    () => {},
    (message) => messages.push(message),
  );

  await getBytes(
    new Response(new TextEncoder().encode(stream)).body!,
    getLines((line, fieldLength) => onLine(line, fieldLength)),
  );

  return messages;
};

describe('getMessages', () => {
  it('does not dispatch a block that only carries a comment or a keepalive', async () => {
    const messages = await collect(': keep-alive\n\n');

    expect(messages).toEqual([]);
  });

  it('does not dispatch a blank line before the first field', async () => {
    const messages = await collect('\n\ndata: "hello"\n\n');

    expect(messages).toEqual([{ data: '"hello"', event: '', id: '' }]);
  });

  it('still dispatches every block that carries data', async () => {
    const messages = await collect('data: "a"\n\ndata: "b"\n\n');

    expect(messages.map((message) => message.data)).toEqual(['"a"', '"b"']);
  });

  it('dispatches a block whose data field is present and empty', async () => {
    const messages = await collect('data:\n\ndata: "b"\n\n');

    expect(messages.map((message) => message.data)).toEqual(['', '"b"']);
  });

  it('does not dispatch a block that carries only id and a comment', async () => {
    const onMessage = vi.fn();
    const onLine = getMessages(vi.fn(), onMessage);

    await getBytes(
      new Response(new TextEncoder().encode(': ping\nid: 7\n\n')).body!,
      getLines((line, fieldLength) => onLine(line, fieldLength)),
    );

    expect(onMessage).not.toHaveBeenCalled();
  });
});
