// @vitest-environment node
import { once } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readJsonLines, writeJsonLine } from './jsonLines';

describe('jsonLines', () => {
  it('escapes U+2028 and U+2029 when writing JSON lines', () => {
    const output = new PassThrough();
    let written = '';
    output.setEncoding('utf8');
    output.on('data', (chunk) => {
      written += chunk;
    });

    const value = { text: 'a\u2028b\u2029c' };
    writeJsonLine(output, value);

    expect(written).not.toContain('\u2028');
    expect(written).not.toContain('\u2029');
    expect(written.endsWith('\n')).toBe(true);
    expect(JSON.parse(written.trimEnd())).toEqual(value);
  });

  it('reads raw unescaped U+2028 and U+2029 across split UTF-8 byte chunks without splitting lines', async () => {
    const input = new PassThrough();
    const received: unknown[] = [];
    const reader = readJsonLines(input, (line) => {
      received.push(JSON.parse(line));
    });

    const closed = once(reader, 'close');
    const first = Buffer.from(
      `${JSON.stringify({ id: 1, text: 'a\u2028\u2028b\u2029c' })}\r\n`,
      'utf8',
    );
    const second = Buffer.from(`${JSON.stringify({ id: 2, text: 'ok' })}\n`, 'utf8');
    const combined = Buffer.concat([first, second]);

    // Split mid-UTF-8 sequence inside U+2028 (0xE2 0x80 0xA8)
    const sepOffset = combined.indexOf(Buffer.from([0xe2, 0x80, 0xa8]));
    expect(sepOffset).toBeGreaterThan(0);
    input.write(combined.subarray(0, sepOffset + 1));
    input.write(combined.subarray(sepOffset + 1));
    input.end();

    await closed;
    expect(received).toEqual([
      { id: 1, text: 'a\u2028\u2028b\u2029c' },
      { id: 2, text: 'ok' },
    ]);
  });
});
