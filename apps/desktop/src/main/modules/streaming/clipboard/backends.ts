import { spawn } from 'node:child_process';

import { readPasteboard, writePasteboard } from '@lobechat/electron-mac-stream';

import type { ClipboardBackend } from './endpoints';

/** The Mac's own clipboard, for the desktop source. */
export const macClipboard: ClipboardBackend = {
  read: async () => {
    const content = readPasteboard();
    return content ? { bytes: content.data, mime: content.mime } : undefined;
  },
  write: async (content) => writePasteboard({ data: content.bytes, mime: content.mime }),
};

const simctl = (args: string[], input?: Uint8Array) =>
  new Promise<Buffer>((resolve, reject) => {
    const child = spawn('xcrun', ['simctl', ...args]);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else
        reject(
          new Error(
            Buffer.concat(err).toString().trim() || `simctl ${args[0]} exited with ${code}`,
          ),
        );
    });
    child.stdin.end(input);
  });

/**
 * A Simulator's own pasteboard, never the Mac's: what `simctl pbcopy` and `pbpaste` reach. They
 * carry text only, so an image is refused with a message saying where it can go.
 */
export const simulatorClipboard = (udid: string): ClipboardBackend => ({
  read: async () => {
    const bytes = await simctl(['pbpaste', udid]);
    return bytes.length > 0 ? { bytes, mime: 'text/plain' } : undefined;
  },
  write: async (content) => {
    if (content.mime !== 'text/plain') {
      throw new Error('A Simulator takes text only; images can be pasted on the desktop.');
    }
    await simctl(['pbcopy', udid], content.bytes);
  },
});
