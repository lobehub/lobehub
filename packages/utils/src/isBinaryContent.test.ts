import { describe, expect, it } from 'vitest';

import { decodeTextBuffer, isUtf16Buffer, sniffBinaryBuffer } from './isBinaryContent';

const utf8 = (text: string) => new TextEncoder().encode(text);

const utf16 = (text: string, order: 'le' | 'be', bom = false) => {
  const units = [...(bom ? '\uFEFF' : ''), ...text].map((ch) => ch.codePointAt(0)!);
  const out = new Uint8Array(units.length * 2);
  for (const [i, code] of units.entries()) {
    const [a, b] = order === 'le' ? [code & 0xff, code >> 8] : [code >> 8, code & 0xff];
    out[i * 2] = a;
    out[i * 2 + 1] = b;
  }
  return out;
};

const concat = (...parts: number[][] | Uint8Array[]) =>
  Uint8Array.from((parts as ArrayLike<number>[]).flatMap((p) => [...p]));

const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('sniffBinaryBuffer', () => {
  describe('empty and BOM handling', () => {
    it('treats an empty buffer as text', () => {
      expect(sniffBinaryBuffer(new Uint8Array(0))).toEqual({ isBinary: false });
    });

    it('treats a UTF-8 BOM as text even when null bytes follow', () => {
      expect(sniffBinaryBuffer(Uint8Array.from([0xef, 0xbb, 0xbf, 0x00, 0x00, 0x01]))).toEqual({
        isBinary: false,
      });
    });

    it('does not treat a truncated UTF-8 BOM as a BOM', () => {
      const result = sniffBinaryBuffer(Uint8Array.from([0xef, 0xbb, 0x00]));
      expect(result).toEqual({ isBinary: true, reason: 'contains null byte' });
    });

    it('treats UTF-16LE and UTF-16BE BOMs as text even for a 2-byte buffer', () => {
      expect(sniffBinaryBuffer(Uint8Array.from([0xff, 0xfe]))).toEqual({ isBinary: false });
      expect(sniffBinaryBuffer(Uint8Array.from([0xfe, 0xff]))).toEqual({ isBinary: false });
    });

    it('lets a UTF-16 BOM override the null-byte rule', () => {
      expect(sniffBinaryBuffer(Uint8Array.from([0xff, 0xfe, 0x00, 0x00, 0x00]))).toEqual({
        isBinary: false,
      });
    });

    it('treats a full UTF-16LE file with BOM as text', () => {
      expect(sniffBinaryBuffer(utf16('hello 你好', 'le', true)).isBinary).toBe(false);
    });
  });

  describe('UTF-16 without BOM', () => {
    it('treats UTF-16LE ASCII text as text', () => {
      expect(sniffBinaryBuffer(utf16('Windows exported log line\r\n', 'le'))).toEqual({
        isBinary: false,
      });
    });

    it('treats UTF-16BE ASCII text as text', () => {
      expect(sniffBinaryBuffer(utf16('big endian text\n', 'be'))).toEqual({ isBinary: false });
    });

    it('treats a 4-byte UTF-16LE sample as text', () => {
      expect(sniffBinaryBuffer(utf16('ab', 'le'))).toEqual({ isBinary: false });
    });

    it('treats a sample under 4 bytes as binary because it cannot be recognised as UTF-16', () => {
      expect(sniffBinaryBuffer(Uint8Array.from([0x61, 0x00]))).toEqual({
        isBinary: true,
        reason: 'contains null byte',
      });
    });

    it('treats odd-length UTF-16LE (truncated sample) as binary', () => {
      const bytes = utf16('hello world', 'le');
      expect(sniffBinaryBuffer(bytes.subarray(0, bytes.length - 1))).toEqual({
        isBinary: true,
        reason: 'contains null byte',
      });
    });

    it('applies the printable ratio to the decoded UTF-16 text', () => {
      // 4 of 10 code units are control chars: 40% > 30%
      const result = sniffBinaryBuffer(utf16('ab\u0001\u0002\u0003\u0004cdef', 'le'));
      expect(result.isBinary).toBe(true);
      expect(result.reason).toBe('40.0% non-printable chars in first 20 bytes');
    });

    it('measures the ratio in characters, not bytes, for UTF-16', () => {
      // 3 of 10 code units = exactly 30%, not above the threshold
      expect(sniffBinaryBuffer(utf16('abcdefg\u0001\u0002\u0003', 'le')).isBinary).toBe(false);
    });
  });

  describe('null bytes and binary formats', () => {
    it('flags a PNG header as binary because of null bytes', () => {
      expect(sniffBinaryBuffer(PNG_HEADER)).toEqual({
        isBinary: true,
        reason: 'contains null byte',
      });
    });

    it('flags a single null byte in otherwise plain UTF-8 text', () => {
      expect(sniffBinaryBuffer(utf8('hello\0world'))).toEqual({
        isBinary: true,
        reason: 'contains null byte',
      });
    });

    it('flags an all-null buffer as binary because it is not detectable as UTF-16', () => {
      expect(sniffBinaryBuffer(new Uint8Array(32)).isBinary).toBe(true);
    });
  });

  describe('plain text', () => {
    it('treats ASCII, CJK and emoji UTF-8 as text', () => {
      expect(sniffBinaryBuffer(utf8('hello, 你好, 😀\n')).isBinary).toBe(false);
    });

    it('does not count tab, LF and CR as non-printable', () => {
      expect(sniffBinaryBuffer(utf8('\t\n\r\t\n\r\t\n\r\t\n\r')).isBinary).toBe(false);
    });

    it('does not count DEL or C1 controls as non-printable', () => {
      expect(sniffBinaryBuffer(utf8('\u007F\u0080\u0085\u009F\u007F')).isBinary).toBe(false);
    });
  });

  describe('30% non-printable threshold', () => {
    it('keeps exactly 30% control characters as text', () => {
      expect(sniffBinaryBuffer(utf8('aaaaaaa\u0001\u0002\u0003'))).toEqual({ isBinary: false });
    });

    it('flags just above 30% control characters as binary with the ratio in the reason', () => {
      const result = sniffBinaryBuffer(utf8('aaaaaa\u0001\u0002\u0003\u0004'));
      expect(result).toEqual({
        isBinary: true,
        reason: '40.0% non-printable chars in first 10 bytes',
      });
    });

    it('flags a buffer made only of control characters', () => {
      const result = sniffBinaryBuffer(new Uint8Array(20).fill(0x01));
      expect(result.isBinary).toBe(true);
      expect(result.reason).toBe('100.0% non-printable chars in first 20 bytes');
    });

    it('reports the sampled byte length, not the character count', () => {
      // 4 control chars + 2 CJK chars (3 bytes each) -> 6 chars, 10 bytes, 66.7% suspect
      const result = sniffBinaryBuffer(utf8('\u0001\u0002\u0003\u0004你好'));
      expect(result.reason).toBe('66.7% non-printable chars in first 10 bytes');
    });
  });

  describe('U+FFFD replacement characters', () => {
    it('counts invalid UTF-8 bytes as suspect and flags a buffer of them', () => {
      const result = sniffBinaryBuffer(new Uint8Array(10).fill(0xff));
      expect(result.isBinary).toBe(true);
      expect(result.reason).toBe('100.0% non-printable chars in first 10 bytes');
    });

    it('keeps exactly 30% invalid bytes as text', () => {
      const bytes = concat(utf8('aaaaaaa'), [0xff, 0xff, 0xff]);
      expect(sniffBinaryBuffer(bytes).isBinary).toBe(false);
    });

    it('flags just above 30% invalid bytes', () => {
      const bytes = concat(utf8('aaaaaa'), [0xff, 0xff, 0xff, 0xff]);
      expect(sniffBinaryBuffer(bytes).isBinary).toBe(true);
    });

    it('counts a literal U+FFFD in valid UTF-8 as suspect', () => {
      expect(sniffBinaryBuffer(utf8('\uFFFD\uFFFD\uFFFD\uFFFDab')).isBinary).toBe(true);
    });

    it('sums replacement characters and control characters together', () => {
      // 2 replacement + 2 control out of 10 = 40%
      const bytes = concat(utf8('aaaaaa'), [0xff, 0xff], utf8('\u0001\u0002'));
      // 6 + 2 + 2 = 10 chars
      expect(sniffBinaryBuffer(bytes).reason).toBe('40.0% non-printable chars in first 10 bytes');
    });
  });
});

describe('isUtf16Buffer', () => {
  it('is true for UTF-16LE and UTF-16BE BOMs', () => {
    expect(isUtf16Buffer(Uint8Array.from([0xff, 0xfe]))).toBe(true);
    expect(isUtf16Buffer(Uint8Array.from([0xfe, 0xff]))).toBe(true);
  });

  it('is true for BOM-less UTF-16 ASCII text in both byte orders', () => {
    expect(isUtf16Buffer(utf16('hello world', 'le'))).toBe(true);
    expect(isUtf16Buffer(utf16('hello world', 'be'))).toBe(true);
  });

  it('is false for UTF-8, UTF-8 BOM, empty and binary buffers', () => {
    expect(isUtf16Buffer(utf8('hello world'))).toBe(false);
    expect(isUtf16Buffer(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]))).toBe(false);
    expect(isUtf16Buffer(new Uint8Array(0))).toBe(false);
    expect(isUtf16Buffer(PNG_HEADER)).toBe(false);
  });

  it('is false for a single byte that starts like a BOM', () => {
    expect(isUtf16Buffer(Uint8Array.from([0xff]))).toBe(false);
  });
});

describe('decodeTextBuffer', () => {
  it('decodes an empty buffer to an empty string', () => {
    expect(decodeTextBuffer(new Uint8Array(0))).toBe('');
  });

  it('decodes UTF-8 and strips the UTF-8 BOM', () => {
    expect(decodeTextBuffer(utf8('héllo 你好'))).toBe('héllo 你好');
    expect(decodeTextBuffer(concat([0xef, 0xbb, 0xbf], utf8('bom text')))).toBe('bom text');
  });

  it('decodes UTF-16LE and UTF-16BE with BOM', () => {
    expect(decodeTextBuffer(utf16('hello 你好', 'le', true))).toBe('hello 你好');
    expect(decodeTextBuffer(utf16('hello 你好', 'be', true))).toBe('hello 你好');
  });

  it('decodes BOM-less UTF-16 in both byte orders', () => {
    expect(decodeTextBuffer(utf16('Windows export\r\n', 'le'))).toBe('Windows export\r\n');
    expect(decodeTextBuffer(utf16('big endian\n', 'be'))).toBe('big endian\n');
  });

  it('returns null for binary content', () => {
    expect(decodeTextBuffer(PNG_HEADER)).toBeNull();
    expect(decodeTextBuffer(utf8('a\0b'))).toBeNull();
  });

  it('returns null for mostly-control text that the sniffer rejects', () => {
    expect(decodeTextBuffer(new Uint8Array(20).fill(0x02))).toBeNull();
  });

  it('returns null instead of replacing invalid bytes below the binary threshold', () => {
    // 1 of 10 chars is invalid UTF-8: the sniffer says text, but the strict decode must reject it
    expect(sniffBinaryBuffer(concat(utf8('abcdefghi'), [0xff])).isBinary).toBe(false);
    expect(decodeTextBuffer(concat(utf8('abcdefghi'), [0xff]))).toBeNull();
  });

  it('returns null for UTF-16 with a BOM that has an odd trailing byte', () => {
    expect(decodeTextBuffer(concat(utf16('hi', 'le', true), [0x61]))).toBeNull();
  });
});
