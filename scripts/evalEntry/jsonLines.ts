import { EventEmitter } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/**
 * Serialize a value as one `\n`-delimited JSON line.
 *
 * `JSON.stringify` leaves U+2028 (Line Separator) and U+2029 (Paragraph Separator) unescaped, which
 * breaks `node:readline` and any line reader that splits on Unicode line terminators.
 */
export const writeJsonLine = (output: Writable, value: unknown) =>
  output.write(
    `${JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')}\n`,
  );

/**
 * Read `\n`-delimited lines from `input` without splitting on `\u2028`, `\u2029`, or bare `\r` the
 * way `node:readline`'s `createInterface` does.
 *
 * Emits `'close'` once `input` ends or closes.
 */
export const readJsonLines = (
  input: Readable,
  onLine: (line: string) => void | Promise<void>,
): EventEmitter => {
  const events = new EventEmitter();
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let closed = false;

  const dispatch = (raw: string) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line) return;
    void onLine(line);
  };

  const close = () => {
    if (closed) return;
    closed = true;
    const tail = buffer + decoder.end();
    buffer = '';
    if (tail) dispatch(tail);
    events.emit('close');
  };

  input.on('data', (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      dispatch(line);
      nl = buffer.indexOf('\n');
    }
  });
  input.on('end', close);
  input.on('close', close);

  return events;
};
