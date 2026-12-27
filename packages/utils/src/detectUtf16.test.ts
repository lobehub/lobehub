import { describe, expect, it } from 'vitest';

import { detectUtf16NoBom } from './detectUtf16';

const le = (text: string) => {
  const out = new Uint8Array(text.length * 2);
  for (const [i, ch] of [...text].entries()) {
    const code = ch.codePointAt(0)!;
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = code >> 8;
  }
  return out;
};

const be = (text: string) => {
  const bytes = le(text);
  for (let i = 0; i < bytes.length; i += 2) [bytes[i], bytes[i + 1]] = [bytes[i + 1], bytes[i]];
  return bytes;
};

/** Build a buffer of `total` code units where the first `ascii` are LE ASCII and the rest are neutral. */
const leWithAsciiPairs = (total: number, ascii: number) => {
  const out = new Uint8Array(total * 2);
  for (let i = 0; i < total; i++) {
    // neutral pair has a non-zero high byte AND a non-zero low byte, so it counts as neither LE nor BE
    out[i * 2] = 0x41;
    out[i * 2 + 1] = i < ascii ? 0x00 : 0x01;
  }
  return out;
};

describe('detectUtf16NoBom', () => {
  it('detects UTF-16LE ASCII text', () => {
    expect(detectUtf16NoBom(le('hello world'))).toBe('utf-16le');
  });

  it('detects UTF-16BE ASCII text', () => {
    expect(detectUtf16NoBom(be('hello world'))).toBe('utf-16be');
  });

  it('returns null for plain UTF-8 / ASCII bytes', () => {
    expect(detectUtf16NoBom(new TextEncoder().encode('hello world!'))).toBeNull();
  });

  it('returns null for an empty buffer', () => {
    expect(detectUtf16NoBom(new Uint8Array(0))).toBeNull();
  });

  it('returns null for samples shorter than 4 bytes', () => {
    expect(detectUtf16NoBom(new Uint8Array([0x61, 0x00]))).toBeNull();
    expect(detectUtf16NoBom(new Uint8Array([0x61, 0x00, 0x62]))).toBeNull();
  });

  it('accepts the minimum 4-byte sample', () => {
    expect(detectUtf16NoBom(le('ab'))).toBe('utf-16le');
  });

  it('returns null for odd-length samples even when the content is UTF-16LE', () => {
    const bytes = le('hello');
    const odd = bytes.subarray(0, bytes.length - 1);
    expect(detectUtf16NoBom(odd)).toBeNull();
  });

  it('returns null when every pair is a null pair', () => {
    expect(detectUtf16NoBom(new Uint8Array(16))).toBeNull();
  });

  it('returns null when LE and BE pair counts tie', () => {
    // one LE pair (a 00) and one BE pair (00 a)
    expect(detectUtf16NoBom(new Uint8Array([0x61, 0x00, 0x00, 0x61]))).toBeNull();
  });

  it('applies a 30% inclusive threshold on ASCII-shaped pairs', () => {
    expect(detectUtf16NoBom(leWithAsciiPairs(10, 3))).toBe('utf-16le');
    expect(detectUtf16NoBom(leWithAsciiPairs(10, 2))).toBeNull();
  });

  it('only samples the first 512 bytes', () => {
    // 512 bytes of LE text followed by an odd tail: the sample itself is even-length LE text
    const head = le('a'.repeat(256));
    const withTail = new Uint8Array(head.length + 89);
    withTail.set(head);
    withTail.fill(0xff, head.length);
    expect(withTail.length % 2).toBe(1);
    expect(detectUtf16NoBom(withTail)).toBe('utf-16le');

    // text only after the first 512 bytes is ignored
    const lateText = new Uint8Array(512 + 64);
    lateText.fill(0x41, 0, 512);
    lateText.fill(0x01, 1, 512);
    lateText.set(le('a'.repeat(32)), 512);
    expect(detectUtf16NoBom(lateText)).toBeNull();
  });
});
