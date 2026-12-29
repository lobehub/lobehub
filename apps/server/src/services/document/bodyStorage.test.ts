// @vitest-environment node
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  copyStoredBody,
  DOCUMENT_BODY_INLINE_MAX_BYTES,
  documentBodyKey,
  readDocumentBody,
  toStoredDocumentBody,
} from './bodyStorage';

const { objects, s3State } = vi.hoisted(() => ({
  objects: new Map<string, { bytes: Uint8Array; contentType?: string }>(),
  s3State: { configured: true },
}));

vi.mock('@/server/modules/S3', () => ({
  FileS3: class {
    constructor() {
      if (!s3State.configured) throw new Error('S3 environment variables are not set completely');
    }

    async getFileByteArray(key: string) {
      const object = objects.get(key);
      if (!object) throw Object.assign(new Error(`NoSuchKey: ${key}`), { name: 'NoSuchKey' });
      return object.bytes;
    }

    async uploadBuffer(key: string, buffer: Buffer, contentType?: string) {
      objects.set(key, { bytes: new Uint8Array(buffer), contentType });
    }
  },
}));

const editorDataWith = (text: string) => ({
  root: { children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }], type: 'root' },
});
/** Editor data whose JSON is exactly `bytes` long. */
const editorDataOfBytes = (bytes: number) => {
  const overhead = Buffer.byteLength(JSON.stringify(editorDataWith('')));
  return editorDataWith('x'.repeat(bytes - overhead));
};
const byteLengthOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

beforeEach(() => {
  objects.clear();
  s3State.configured = true;
});

describe('toStoredDocumentBody', () => {
  it('stores bodies up to 576 KiB inline', () => {
    expect(DOCUMENT_BODY_INLINE_MAX_BYTES).toBe(576 * 1024);
  });

  it('keeps a large body inline when the writer does not have large documents', async () => {
    const body = editorDataOfBytes(700 * 1024);

    await expect(toStoredDocumentBody('doc-1', body, { largeDocument: false })).resolves.toEqual({
      bodyBytes: null,
      bodyKey: null,
      editorData: body,
    });
    expect(objects.size).toBe(0);
  });

  it('keeps a large body inline on a deployment without S3', async () => {
    s3State.configured = false;
    const body = editorDataOfBytes(700 * 1024);

    await expect(toStoredDocumentBody('doc-1', body, { largeDocument: true })).resolves.toEqual({
      bodyBytes: null,
      bodyKey: null,
      editorData: body,
    });
  });

  it('keeps a body of exactly the threshold inline and stores one byte more', async () => {
    const atLimit = editorDataOfBytes(DOCUMENT_BODY_INLINE_MAX_BYTES);
    expect(byteLengthOf(atLimit)).toBe(DOCUMENT_BODY_INLINE_MAX_BYTES);
    const over = editorDataOfBytes(DOCUMENT_BODY_INLINE_MAX_BYTES + 1);

    expect((await toStoredDocumentBody('doc-1', atLimit, { largeDocument: true })).bodyKey).toBe(
      null,
    );
    expect((await toStoredDocumentBody('doc-1', over, { largeDocument: true })).bodyKey).not.toBe(
      null,
    );
  });

  it('gzips a large body into a .json.gz object named by the hash of its uncompressed JSON', async () => {
    const body = editorDataOfBytes(700 * 1024);
    const json = JSON.stringify(body);

    const stored = await toStoredDocumentBody('doc-1', body, { largeDocument: true });

    const sha256 = createHash('sha256').update(json).digest('hex');
    expect(stored).toEqual({
      bodyBytes: Buffer.byteLength(json),
      bodyKey: `documents/doc-1/${sha256}.json.gz`,
      editorData: null,
    });
    const object = objects.get(stored.bodyKey!)!;
    expect(object.bytes.byteLength).toBeLessThan(Buffer.byteLength(json));
    expect(gunzipSync(object.bytes).toString('utf8')).toBe(json);
    await expect(readDocumentBody(stored.bodyKey!)).resolves.toEqual(body);
  });

  it('resolves a lazy flag only for a body over the threshold', async () => {
    const gate = vi.fn(async () => true);

    await toStoredDocumentBody('doc-1', editorDataWith('small'), { largeDocument: gate });
    expect(gate).not.toHaveBeenCalled();

    const stored = await toStoredDocumentBody('doc-1', editorDataOfBytes(700 * 1024), {
      largeDocument: gate,
    });
    expect(gate).toHaveBeenCalledTimes(1);
    expect(stored.bodyKey).toMatch(/\.json\.gz$/);
  });
});

describe('readDocumentBody', () => {
  it('still reads a legacy uncompressed .json object', async () => {
    const body = editorDataWith('legacy');
    const key = documentBodyKey('doc-1', 'a'.repeat(64)).replace(/\.gz$/, '');
    expect(key).toMatch(/\.json$/);
    objects.set(key, { bytes: new Uint8Array(Buffer.from(JSON.stringify(body))) });

    await expect(readDocumentBody(key)).resolves.toEqual(body);
  });
});

describe('copyStoredBody', () => {
  it('copies a gzipped body under the target prefix, keeping its name, content and size', async () => {
    const body = editorDataOfBytes(700 * 1024);
    const stored = await toStoredDocumentBody('doc-1', body, { largeDocument: true });

    const copy = await copyStoredBody(stored.bodyKey!, 'doc-2');

    expect(copy).toEqual({
      bodyBytes: byteLengthOf(body),
      bodyKey: stored.bodyKey!.replace('documents/doc-1/', 'documents/doc-2/'),
    });
    await expect(readDocumentBody(copy.bodyKey)).resolves.toEqual(body);
  });

  it('copies a legacy .json body as .json', async () => {
    const body = editorDataWith('legacy');
    const json = JSON.stringify(body);
    const key = `documents/doc-1/${'b'.repeat(64)}.json`;
    objects.set(key, { bytes: new Uint8Array(Buffer.from(json)) });

    const copy = await copyStoredBody(key, 'doc-2');

    expect(copy).toEqual({
      bodyBytes: Buffer.byteLength(json),
      bodyKey: `documents/doc-2/${'b'.repeat(64)}.json`,
    });
    await expect(readDocumentBody(copy.bodyKey)).resolves.toEqual(body);
  });
});
