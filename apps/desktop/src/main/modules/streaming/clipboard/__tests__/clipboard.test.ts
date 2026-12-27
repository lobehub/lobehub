import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ClipboardBackend, ClipboardClient, ClipboardServer } from '../endpoints';
import {
  CLIPBOARD_CHUNK_BYTES,
  CLIPBOARD_MAX_BYTES,
  type ClipboardContent,
  ClipboardReceiver,
  type ClipboardWire,
  encodeContent,
} from '../transfer';

/** Random bytes as the plain Uint8Array the receiver produces, so contents compare equal. */
const bytes = (length: number) => new Uint8Array(randomBytes(length));

const text = (value: string): ClipboardContent => ({
  bytes: new TextEncoder().encode(value),
  mime: 'text/plain',
});

/** A client and a server joined as the reliable, ordered channel joins them, one message at a time. */
const connect = (backend: () => ClipboardBackend | undefined) => {
  const toServer: ClipboardWire[] = [];
  const toClient: ClipboardWire[] = [];
  const server = new ClipboardServer({ backend, send: (wire) => toClient.push(wire) });
  const client = new ClipboardClient({ send: (wire) => toServer.push(wire), timeoutMs: 1000 });
  const pump = async () => {
    while (toServer.length > 0 || toClient.length > 0) {
      for (const wire of toServer.splice(0)) await server.onMessage(wire);
      for (const wire of toClient.splice(0)) client.onMessage(wire);
    }
  };
  return { client, pump, toServer };
};

const memoryBackend = (initial?: ClipboardContent) => {
  let stored = initial;
  return {
    backend: {
      read: async () => stored,
      write: async (content: ClipboardContent) => {
        stored = content;
      },
    } satisfies ClipboardBackend,
    stored: () => stored,
  };
};

describe('clipboard transfer', () => {
  it('splits contents into chunks and reassembles them byte for byte', () => {
    const image: ClipboardContent = {
      bytes: bytes(CLIPBOARD_CHUNK_BYTES * 2 + 5),
      mime: 'image/png',
    };
    const wires = encodeContent(7, image);
    expect(wires).toHaveLength(4);
    const receiver = new ClipboardReceiver();
    const results = wires.map((wire) => receiver.push(wire));
    expect(results.slice(0, 3)).toEqual([undefined, undefined, undefined]);
    expect(results[3]).toEqual({ content: image, id: 7, kind: 'content' });
  });

  it('delivers empty text at once, from the header alone', () => {
    const receiver = new ClipboardReceiver();
    expect(receiver.push(encodeContent(1, text(''))[0])).toMatchObject({ id: 1, kind: 'content' });
  });

  it('rejects what a peer must not send', () => {
    const receiver = new ClipboardReceiver();
    expect(receiver.push(Buffer.from([1, 2]))).toMatchObject({ kind: 'invalid' });
    expect(receiver.push('{nope')).toMatchObject({ kind: 'invalid' });
    const oversized = JSON.stringify({
      id: 1,
      mime: 'image/png',
      size: CLIPBOARD_MAX_BYTES + 1,
      t: 'data',
    });
    expect(receiver.push(oversized)).toMatchObject({ kind: 'invalid' });
    const svg = JSON.stringify({ id: 1, mime: 'image/svg+xml', size: 3, t: 'data' });
    expect(receiver.push(svg)).toMatchObject({ kind: 'invalid' });

    // More bytes than announced drop the transfer instead of overrunning its buffer.
    receiver.push(JSON.stringify({ id: 2, mime: 'text/plain', size: 2, t: 'data' }));
    expect(receiver.push(Buffer.from([1, 2, 3]))).toMatchObject({ kind: 'invalid' });
    expect(receiver.push(Buffer.from([1]))).toMatchObject({ kind: 'invalid' });
  });

  it('refuses to encode contents over 10 MB', () => {
    expect(() =>
      encodeContent(1, { bytes: new Uint8Array(CLIPBOARD_MAX_BYTES + 1), mime: 'image/png' }),
    ).toThrow(/10 MB/);
  });
});

describe('ClipboardClient ↔ ClipboardServer', () => {
  it("puts the viewer's clipboard on the streamed source's, and fetches it back", async () => {
    const memory = memoryBackend();
    const { client, pump } = connect(() => memory.backend);
    const image: ClipboardContent = { bytes: bytes(40_000), mime: 'image/png' };

    const put = client.put(image);
    await pump();
    await expect(put).resolves.toBeUndefined();
    expect(memory.stored()).toEqual(image);

    const get = client.get();
    await pump();
    await expect(get).resolves.toEqual(image);
  });

  it('reports an empty clipboard as nothing, and backend failures with their message', async () => {
    const { client, pump } = connect(() => memoryBackend().backend);
    const get = client.get();
    await pump();
    await expect(get).resolves.toBeUndefined();

    const failing = connect(() => ({
      read: async () => {
        throw new Error('pasteboard locked');
      },
      write: async () => {
        throw new Error('A Simulator takes text only');
      },
    }));
    const put = failing.client.put({ bytes: randomBytes(10), mime: 'image/png' });
    const fetch = failing.client.get();
    await failing.pump();
    await expect(put).rejects.toThrow('A Simulator takes text only');
    await expect(fetch).rejects.toThrow('pasteboard locked');
  });

  it('fails while nothing is streamed', async () => {
    const { client, pump } = connect(() => undefined);
    const put = client.put(text('hi'));
    await pump();
    await expect(put).rejects.toThrow('Nothing is being streamed yet.');
  });

  describe('when the publisher does not answer', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('times out, and fails what is pending when the session closes', async () => {
      const { client } = connect(() => undefined);
      const timedOut = client.get();
      const assertion = expect(timedOut).rejects.toThrow('did not answer');
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;

      const pending = client.put(text('x'));
      client.close();
      await expect(pending).rejects.toThrow('The stream ended.');
    });
  });

  it('checks the size before sending anything', async () => {
    const { client, toServer } = connect(() => undefined);
    await expect(
      client.put({ bytes: new Uint8Array(CLIPBOARD_MAX_BYTES + 1), mime: 'image/png' }),
    ).rejects.toThrow(/10 MB/);
    expect(toServer).toEqual([]);
  });
});
