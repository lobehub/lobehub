import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip as gunzipCallback, gzip as gzipCallback } from 'node:zlib';

import { documentHistories, documents } from '@lobechat/database/schemas';
import debug from 'debug';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { isValidEditorData } from '@/libs/editor/isValidEditorData';
import { FileS3 } from '@/server/modules/S3';

import type { DatabaseLike } from './types';

const log = debug('lobe-server:document:body-storage');

const gzip = promisify(gzipCallback);
const gunzip = promisify(gunzipCallback);

/**
 * Serialized editor bodies above this size are stored in object storage, with
 * only their key and size on the row. `content` (Markdown) always stays inline
 * for search and agents. The Free plan's 512 KiB limit plus its 10% grace, so a
 * Free page never leaves the database.
 */
export const DOCUMENT_BODY_INLINE_MAX_BYTES = 576 * 1024;

/**
 * Objects are gzipped JSON. Stored as `application/gzip` without a
 * `Content-Encoding`, so no client or CDN decompresses them on the way and a
 * read always gets the bytes that were written.
 */
const GZIP_BODY_CONTENT_TYPE = 'application/gzip';
const GZIP_BODY_SUFFIX = '.json.gz';

/** Every stored body of a document lives under this prefix. */
export const documentBodyPrefix = (documentId: string) => `documents/${documentId}/`;

/**
 * Content-addressed by the hash of the uncompressed JSON, so writing the same
 * body twice reuses the object. Bodies stored before compression end in `.json`
 * and are read as they are.
 */
export const documentBodyKey = (documentId: string, sha256: string) =>
  `${documentBodyPrefix(documentId)}${sha256}${GZIP_BODY_SUFFIX}`;

const isGzipBodyKey = (key: string) => key.endsWith(GZIP_BODY_SUFFIX);

/** The JSON a stored object holds, decompressing a `.json.gz` one. */
const decodeStoredBody = async (key: string, bytes: Uint8Array): Promise<Buffer> =>
  isGzipBodyKey(key) ? gunzip(bytes) : Buffer.from(bytes);

/**
 * Whether the writer has large documents (`large_document`), which turns S3
 * tiering on. Either the evaluated flag or a resolver for it; a resolver runs
 * only for a body over the inline threshold, so small saves never read the flag.
 */
export type LargeDocumentGate = boolean | (() => Promise<boolean>);

export interface ToStoredDocumentBodyOptions {
  largeDocument: LargeDocumentGate;
  /** `JSON.stringify(editorData)` when the caller already has it (its size check). */
  serialized?: string;
}

/** The columns a body occupies on a `documents` or `document_histories` row. */
export interface StoredDocumentBody {
  bodyBytes: number | null;
  bodyKey: string | null;
  editorData: Record<string, any> | null;
}

interface BodyRow {
  bodyKey?: string | null;
  editorData?: unknown;
}

/** The file store, or `null` on a deployment without S3; bodies then stay inline. */
const getBodyS3 = (): FileS3 | null => {
  try {
    return new FileS3();
  } catch (error) {
    log('S3 is not configured, document bodies stay inline: %O', error);
    return null;
  }
};

/**
 * The columns to write for `editorData`: inline under the threshold, or when
 * the writer does not have large documents, otherwise gzipped to S3 with the
 * row keeping the key and the uncompressed size. `null` clears all three.
 *
 * Turning the flag off writes the next save inline again; stored bodies stay
 * readable whatever the flag says.
 */
export const toStoredDocumentBody = async (
  documentId: string,
  editorData: Record<string, any> | null,
  { largeDocument, serialized }: ToStoredDocumentBodyOptions,
): Promise<StoredDocumentBody> => {
  const inline = { bodyBytes: null, bodyKey: null, editorData };
  if (editorData === null || largeDocument === false) return inline;

  const text = serialized ?? JSON.stringify(editorData);
  if (Buffer.byteLength(text) <= DOCUMENT_BODY_INLINE_MAX_BYTES) return inline;

  if (typeof largeDocument === 'function' && !(await largeDocument())) return inline;

  const s3 = getBodyS3();
  if (!s3) return inline;

  const json = Buffer.from(text);
  const key = documentBodyKey(documentId, createHash('sha256').update(json).digest('hex'));
  await s3.uploadBuffer(key, await gzip(json), GZIP_BODY_CONTENT_TYPE, undefined, {
    private: true,
  });
  return { bodyBytes: json.byteLength, bodyKey: key, editorData: null };
};

/**
 * Copies a stored body into `targetDocumentId`'s prefix, keeping its content
 * hash, so the copy outlives the source's prefix being deleted. Passed to the
 * database copy paths as `copyStoredBody`.
 */
export const copyStoredBody = async (
  sourceKey: string,
  targetDocumentId: string,
): Promise<{ bodyBytes: number; bodyKey: string }> => {
  const s3 = getBodyS3();
  if (!s3) throw new Error(`Document body ${sourceKey} is in S3, but S3 is not configured`);

  const bytes = await s3.getFileByteArray(sourceKey, { op: 'document.copyBody' });
  // The object is copied as it is (gzipped or not) under the same name, so the
  // key keeps both the content hash and the suffix its reads go by.
  const bodyKey = `${documentBodyPrefix(targetDocumentId)}${sourceKey.split('/').at(-1)!}`;
  const gzipped = isGzipBodyKey(sourceKey);
  await s3.uploadBuffer(
    bodyKey,
    Buffer.from(bytes),
    gzipped ? GZIP_BODY_CONTENT_TYPE : 'application/json',
    undefined,
    { private: true },
  );
  // `bodyBytes` is the uncompressed size, like the row of a fresh write.
  const bodyBytes = gzipped
    ? (await decodeStoredBody(sourceKey, bytes)).byteLength
    : bytes.byteLength;
  return { bodyBytes, bodyKey };
};

/** Reads a body stored at `key`. Throws when it cannot be read: a page must not open empty. */
export const readDocumentBody = async (key: string): Promise<Record<string, any>> => {
  const s3 = getBodyS3();
  if (!s3) throw new Error(`Document body ${key} is in S3, but S3 is not configured`);

  const bytes = await s3.getFileByteArray(key, { op: 'document.readBody' });
  const json = await decodeStoredBody(key, bytes);
  const editorData = JSON.parse(json.toString('utf8')) as unknown;
  if (!isValidEditorData(editorData)) throw new Error(`Document body ${key} is not editor data`);
  return editorData;
};

/** The row with `editorData` read back from S3 when the body is stored there. */
export const resolveDocumentBody = async <T extends BodyRow>(row: T): Promise<T> => {
  if (!row.bodyKey || row.editorData != null) return row;
  return { ...row, editorData: await readDocumentBody(row.bodyKey) };
};

/** Same as {@link resolveDocumentBody}, keeping `undefined` for a missing row. */
export const resolveOptionalDocumentBody = async <T extends BodyRow>(
  row: T | undefined,
): Promise<T | undefined> => (row ? resolveDocumentBody(row) : row);

/**
 * Removes every stored body of a deleted document. Best effort: a body left
 * behind is unreachable, never wrong.
 */
export const deleteDocumentBodies = async (documentId: string) => {
  const s3 = getBodyS3();
  if (!s3) return;

  const prefix = documentBodyPrefix(documentId);
  try {
    // Bounded: a document writes one object per distinct large body.
    for (let page = 0; page < 20; page++) {
      const keys = await s3.listFileKeys(prefix);
      if (keys.length === 0) return;
      await s3.deleteFiles(keys);
    }
  } catch (error) {
    console.error('[DocumentBodyStorage] failed to delete bodies of %s:', documentId, error);
  }
};

/**
 * Takes the document's row lock for a write that stores or releases one of its
 * bodies. Writers take it before uploading and hold it until their row commits;
 * a release takes it before checking references and holds it while deleting.
 * Bodies are content-addressed, so a save can re-store the very key a release is
 * deleting; the lock orders the two, and the release sees the save's reference.
 */
export const lockDocumentBodies = async (runner: DatabaseLike, documentId: string) => {
  await runner.execute(
    sql`SELECT 1 FROM ${documents} WHERE ${documents.id} = ${documentId} FOR UPDATE`,
  );
};

/** The document a body key belongs to, from its `documents/{documentId}/` prefix. */
const documentIdOfBodyKey = (key: string) => {
  const [prefix, documentId] = key.split('/');
  return prefix === 'documents' && documentId ? documentId : undefined;
};

/**
 * Deletes the bodies at `keys` that no document or version row references any
 * more. Call after the write that dropped them commits. A body is only ever
 * referenced by rows of the document its key names (copies re-store theirs), so
 * the check reads that document's rows only, under its row lock (see
 * {@link lockDocumentBodies}). Best effort.
 */
export const releaseDocumentBodyKeys = async (db: LobeChatDatabase, keys: string[]) => {
  const candidates = [...new Set(keys)].filter(Boolean);
  if (candidates.length === 0) return;
  const s3 = getBodyS3();
  if (!s3) return;

  for (const key of candidates) {
    const documentId = documentIdOfBodyKey(key);
    if (!documentId) continue;
    try {
      await db.transaction(async (tx) => {
        await lockDocumentBodies(tx, documentId);
        const [document] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.id, documentId), eq(documents.bodyKey, key)))
          .limit(1);
        if (document) return;
        const [version] = await tx
          .select({ id: documentHistories.id })
          .from(documentHistories)
          .where(
            and(eq(documentHistories.documentId, documentId), eq(documentHistories.bodyKey, key)),
          )
          .limit(1);
        if (version) return;
        // Deleted while the lock is held: a save of these bytes waits for it, then
        // uploads the object again before its row can reference it.
        await s3.deleteFile(key);
      });
    } catch (error) {
      console.error('[DocumentBodyStorage] failed to release body %s:', key, error);
    }
  }
};

/**
 * Removes the stored bodies of documents a hard delete removed. Registered as the
 * database package's document body sweeper; documents that still exist (the
 * delete has not committed, or did not happen) keep their bodies.
 */
export const sweepDeletedDocumentBodies = async (db: LobeChatDatabase, documentIds: string[]) => {
  const ids = [...new Set(documentIds)];
  if (ids.length === 0) return;

  const alive = await db
    .select({ id: documents.id })
    .from(documents)
    .where(inArray(documents.id, ids));
  const aliveIds = new Set(alive.map((row) => row.id));
  for (const id of ids) {
    if (!aliveIds.has(id)) await deleteDocumentBodies(id);
  }
};
