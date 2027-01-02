import net from 'node:net';

// A test client for the helper's viewer link (apps/stream-mac, StreamLink): frames are
// [u32 big-endian length][u8 kind][body], the length counting kind and body.

export type LinkFrame =
  | { kind: 'message'; message: Record<string, unknown> }
  | { codec: 'h264' | 'h265'; key: boolean; kind: 'video'; nalTypes: number[]; timestamp: number }
  | { kind: 'audio'; size: number }
  | { binary: boolean; data: Buffer; kind: 'clipboard' | 'files' };

const decode = (kind: number, body: Buffer): LinkFrame | undefined => {
  switch (kind) {
    case 1: {
      return { kind: 'message', message: JSON.parse(body.toString('utf8')) };
    }
    case 2: {
      const codec = body[0] === 0 ? 'h264' : 'h265';
      const nalTypes: number[] = [];
      for (let offset = 6; offset + 4 <= body.length;) {
        const size = body.readUInt32BE(offset);
        const first = body[offset + 4];
        nalTypes.push(codec === 'h264' ? first & 0x1f : (first >> 1) & 0x3f);
        offset += 4 + size;
      }
      return {
        codec,
        key: body[1] === 1,
        kind: 'video',
        nalTypes,
        timestamp: body.readUInt32BE(2),
      };
    }
    case 3: {
      return { kind: 'audio', size: body.length - 4 };
    }
    case 4:
    case 5: {
      return {
        binary: body[0] === 1,
        data: body.subarray(1),
        kind: kind === 4 ? 'clipboard' : 'files',
      };
    }
  }
  return undefined;
};

export const connectViewerLink = (path: string) =>
  new Promise<{
    close: () => void;
    frames: LinkFrame[];
    messages: () => Record<string, unknown>[];
    send: (message: Record<string, unknown>) => void;
  }>((resolve, reject) => {
    const socket = net.createConnection(path);
    const frames: LinkFrame[] = [];
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (buffer.length < 4 + length) break;
        const frame = decode(buffer[4], buffer.subarray(5, 4 + length));
        buffer = buffer.subarray(4 + length);
        if (frame) frames.push(frame);
      }
    });
    socket.once('error', reject);
    socket.once('connect', () =>
      resolve({
        close: () => socket.destroy(),
        frames,
        messages: () =>
          frames.flatMap((frame) => (frame.kind === 'message' ? [frame.message] : [])),
        send: (message) => {
          const body = Buffer.from(JSON.stringify(message), 'utf8');
          const header = Buffer.alloc(5);
          header.writeUInt32BE(body.length + 1, 0);
          header[4] = 1;
          socket.write(Buffer.concat([header, body]));
        },
      }),
    );
  });
