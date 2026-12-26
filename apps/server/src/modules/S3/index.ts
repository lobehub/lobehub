import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { reportLargeAllocation } from '@lobechat/const/largeAllocation';
import mime from 'mime';
import { z } from 'zod';

import { fileEnv } from '@/envs/file';
import { YEAR } from '@/utils/units';

import { addContentMd5ToDeleteObjects } from './contentMd5';

export const fileSchema = z.object({
  Key: z.string(),
  LastModified: z.date(),
  Size: z.number(),
});

export const listFileSchema = z.array(fileSchema);

export type FileType = z.infer<typeof fileSchema>;

const DEFAULT_S3_REGION = 'us-east-1';

/** Options for reading a whole object into memory. */
export interface ObjectVersion {
  etag?: string;
  versionId?: string;
}
export interface ReadObjectOptions {
  /**
   * Refuse objects larger than this many bytes, before the body is read.
   * Throws {@link FileTooLargeError}.
   */
  maxBytes?: number;
  /** Names the caller in the large-allocation log, e.g. `asr.transcribe`. */
  op?: string;
  /** Request a byte prefix for format detection. */
  prefixBytes?: number;
}

/**
 * A stored object was larger than the caller's {@link ReadObjectOptions.maxBytes}.
 * Thrown before the body is read, so nothing was buffered.
 */
export class FileTooLargeError extends RangeError {
  readonly bytes: number;
  readonly maxBytes: number;

  constructor(bytes: number, maxBytes: number) {
    super(`File is ${bytes} bytes, more than the ${maxBytes}-byte limit`);
    this.name = 'FileTooLargeError';
    this.bytes = bytes;
    this.maxBytes = maxBytes;
  }
}
const PUBLIC_READ_ACL_HEADER = 'public-read';
// S3 DeleteObjects rejects more than 1000 keys per request.
const DELETE_OBJECTS_MAX_KEYS = 1000;
// A multipart upload has at most 10,000 parts, so the part-number marker advances at most that often.
const MAX_LIST_PARTS_PAGES = 10_000;
/**
 * Part size for `uploadStream`. Above S3's 5 MiB minimum, and every part but
 * the last has exactly this size, which Cloudflare R2 requires. 10,000 parts
 * of 8 MiB allow files up to about 78 GiB.
 */
const STREAM_UPLOAD_PART_SIZE = 8 * 1024 * 1024;

/** Settles like `promise`, or rejects with the signal's reason as soon as it aborts. */
const raceAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(signal.reason);
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
};

const encodeContentDispositionFilename = (fileName: string) =>
  encodeURIComponent(fileName || 'download').replaceAll(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export interface PreSignedUpload {
  headers?: Record<string, string>;
  url: string;
}

export class S3 {
  /** Sends requests from this server, through the internal endpoint when one is set. */
  private readonly client: S3Client;

  /** Signs URLs that browsers and model providers open, so it keeps the public endpoint. */
  private readonly presignClient: S3Client;

  private readonly bucket: string;

  private readonly setAcl: boolean;

  constructor(
    accessKeyId: string | undefined,
    secretAccessKey: string | undefined,
    endpoint: string | undefined,
    options?: {
      bucket?: string;
      forcePathStyle?: boolean;
      /** Endpoint this server reaches S3 through, when `endpoint` is only reachable from outside. */
      internalEndpoint?: string;
      region?: string;
      setAcl?: boolean;
    },
  ) {
    if (!accessKeyId || !secretAccessKey || !endpoint)
      throw new Error('S3 environment variables are not set completely, please check your env');
    if (!options?.bucket) throw new Error('S3 bucket is not set, please check your env');

    this.bucket = options?.bucket;
    this.setAcl = options?.setAcl || false;

    const createClient = (clientEndpoint: string) => {
      const client = new S3Client({
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
        endpoint: clientEndpoint,
        forcePathStyle: options?.forcePathStyle,
        region: options?.region || DEFAULT_S3_REGION,
        // refs: https://github.com/lobehub/lobe-chat/pull/5479
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
      addContentMd5ToDeleteObjects(client);
      return client;
    };

    const internalEndpoint = options?.internalEndpoint;
    this.presignClient = createClient(endpoint);
    this.client =
      internalEndpoint && internalEndpoint !== endpoint
        ? createClient(internalEndpoint)
        : this.presignClient;
  }

  public async deleteFile(key: string, version?: ObjectVersion) {
    const id = version?.versionId;
    const versionId = id && id !== 'null' ? id : undefined;
    if (version && !versionId && !version.etag) throw new Error('Missing object version');
    const command = new DeleteObjectCommand({
      ...(versionId ? { VersionId: versionId } : version?.etag ? { IfMatch: version.etag } : {}),
      Bucket: this.bucket,
      Key: key,
    });

    return this.client.send(command);
  }

  public async deleteFiles(keys: string[]) {
    const batches = [];
    for (let i = 0; i < keys.length; i += DELETE_OBJECTS_MAX_KEYS) {
      batches.push(keys.slice(i, i + DELETE_OBJECTS_MAX_KEYS));
    }
    if (batches.length === 0) batches.push([]);

    const results = [];
    for (const batch of batches) {
      const command = new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: { Objects: batch.map((key) => ({ Key: key })) },
      });
      results.push(await this.client.send(command));
    }

    return results.at(-1)!;
  }

  /**
   * Up to `limit` keys under `prefix`, in the bucket's lexical order — one
   * page, never the whole listing, so a caller sweeping a prefix stays bounded.
   */
  public async listFileKeys(prefix: string, limit = 1000): Promise<string[]> {
    const response = await this.client.send(
      new ListObjectsV2Command({ Bucket: this.bucket, MaxKeys: limit, Prefix: prefix }),
    );

    return (response.Contents ?? []).flatMap((object) => (object.Key ? [object.Key] : []));
  }

  /** Like listFileKeys, with each object's ETag (unquoted) and size. */
  public async listFileObjects(
    prefix: string,
    limit = 1000,
  ): Promise<{ etag: string; key: string; size: number }[]> {
    const response = await this.client.send(
      new ListObjectsV2Command({ Bucket: this.bucket, MaxKeys: limit, Prefix: prefix }),
    );

    return (response.Contents ?? []).flatMap((object) =>
      object.Key
        ? [
            {
              etag: (object.ETag ?? '').replaceAll('"', ''),
              key: object.Key,
              size: object.Size ?? 0,
            },
          ]
        : [],
    );
  }

  public async getFileContent(
    key: string,
    byteLength?: number,
    options: ReadObjectOptions = {},
  ): Promise<string> {
    const boundedLength = byteLength ? Math.max(1, Math.floor(byteLength)) : undefined;
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...(boundedLength ? { Range: `bytes=0-${boundedLength - 1}` } : {}),
    });

    const response = await this.client.send(command);

    if (!response.Body) {
      throw new Error(`No body in response with ${key}`);
    }

    this.checkObjectSize(response, { op: 's3.getFileContent', ...options });

    return response.Body.transformToString();
  }

  public async getFileStream(
    key: string,
    abortSignal: AbortSignal,
  ): Promise<AsyncIterable<Uint8Array>> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    const { Body } = await this.client.send(command, { abortSignal });
    if (!Body || !(Symbol.asyncIterator in Body)) throw new Error('Missing storage stream');
    return Body;
  }

  public async getFileByteArray(key: string, options: ReadObjectOptions = {}): Promise<Uint8Array> {
    const command = new GetObjectCommand({
      ...(options.prefixBytes
        ? { Range: 'bytes=0-' + (Math.max(1, Math.floor(options.prefixBytes)) - 1) }
        : {}),
      Bucket: this.bucket,
      Key: key,
    });

    const response = await this.client.send(command);

    if (!response.Body) {
      throw new Error(`No body in response with ${key}`);
    }

    this.checkObjectSize(response, { op: 's3.getFileByteArray', ...options });

    return response.Body.transformToByteArray();
  }

  /**
   * Before a whole body is read into memory: refuse it past `maxBytes` (closing
   * the stream so the rest is never downloaded) and log it when it is large.
   * Uses the response's ContentLength, so no extra request.
   */
  private checkObjectSize(
    response: { Body?: unknown; ContentLength?: number },
    { maxBytes, op }: ReadObjectOptions & { op: string },
  ) {
    const bytes = response.ContentLength;
    if (bytes === undefined) return;

    if (maxBytes !== undefined && bytes > maxBytes) {
      reportLargeAllocation({ bytes, limitBytes: maxBytes, op, rejected: true });
      (response.Body as { destroy?: () => void } | undefined)?.destroy?.();
      throw new FileTooLargeError(bytes, maxBytes);
    }

    reportLargeAllocation({ bytes, limitBytes: maxBytes, op });
  }

  /**
   * Get file metadata from S3 using HeadObject
   * This is used to verify actual file size from S3 instead of trusting client-provided values
   */
  public async getFileMetadata(
    key: string,
  ): Promise<{ contentLength: number; contentType?: string }> {
    const command = new HeadObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    const response = await this.client.send(command);

    return {
      contentLength: response.ContentLength ?? 0,
      contentType: response.ContentType,
    };
  }

  public async createPreSignedUrl(key: string, contentLength?: number): Promise<string> {
    const upload = await this.createPreSignedUpload(key, contentLength);
    return upload.url;
  }

  /**
   * A presigned PUT for one object. `private` signs it without the public-read
   * ACL `S3_SET_ACL` otherwise applies — for a transient copy that must only be
   * reachable through a short-lived signed GET.
   */
  public async createPreSignedUpload(
    key: string,
    contentLength?: number,
    options?: { private?: boolean },
  ): Promise<PreSignedUpload> {
    const publicRead = this.setAcl && !options?.private;
    const command = new PutObjectCommand({
      ACL: publicRead ? PUBLIC_READ_ACL_HEADER : undefined,
      Bucket: this.bucket,
      ...(contentLength === undefined ? {} : { ContentLength: contentLength }),
      Key: key,
    });

    const url = await getSignedUrl(this.presignClient, command, { expiresIn: 3600 });

    return {
      headers: publicRead ? { 'x-amz-acl': PUBLIC_READ_ACL_HEADER } : undefined,
      url,
    };
  }

  public async createMultipartUpload(
    key: string,
    contentType?: string,
    options?: {
      abortSignal?: AbortSignal;
      /** Never grant public read, even when S3_SET_ACL makes uploads public. */
      private?: boolean;
    },
  ): Promise<string> {
    const response = await this.client.send(
      new CreateMultipartUploadCommand({
        ACL: this.setAcl && !options?.private ? PUBLIC_READ_ACL_HEADER : undefined,
        Bucket: this.bucket,
        ContentType: contentType || undefined,
        Key: key,
      }),
      { abortSignal: options?.abortSignal },
    );

    if (!response.UploadId) throw new Error(`S3 did not return an upload id for ${key}`);

    return response.UploadId;
  }

  public async createPreSignedUploadPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength?: number,
  ): Promise<string> {
    const command = new UploadPartCommand({
      Bucket: this.bucket,
      ...(contentLength === undefined ? {} : { ContentLength: contentLength }),
      Key: key,
      PartNumber: partNumber,
      UploadId: uploadId,
    });

    return getSignedUrl(this.presignClient, command, { expiresIn: 3600 });
  }

  /**
   * Lists every uploaded part of a multipart upload.
   *
   * Pages by `IsTruncated` instead of the SDK's `paginateListParts`, which only
   * checks that `NextPartNumberMarker` is present. Cloudflare R2 returns that
   * marker on the last page too (`IsTruncated: false, NextPartNumberMarker: '2'`)
   * and `'0'` on the empty page after it, so the SDK paginator re-lists the parts
   * forever and the request hangs until the gateway times out.
   */
  private async listMultipartParts(key: string, uploadId: string) {
    const parts = new Map<number, { ETag: string; PartNumber: number; Size?: number }>();
    let marker: string | undefined;

    for (let page = 0; page < MAX_LIST_PARTS_PAGES; page++) {
      const result = await this.client.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: key,
          PartNumberMarker: marker,
          UploadId: uploadId,
        }),
      );

      for (const part of result.Parts ?? []) {
        if (!part.ETag || !part.PartNumber) continue;
        parts.set(part.PartNumber, {
          ETag: part.ETag,
          PartNumber: part.PartNumber,
          Size: part.Size,
        });
      }

      const next = result.NextPartNumberMarker;
      // Stop on the last page, and on any marker that does not move forward.
      if (!result.IsTruncated || !next || Number(next) <= Number(marker ?? 0)) {
        return [...parts.values()];
      }
      marker = next;
    }

    throw new Error(
      `S3 multipart upload ${uploadId} lists more than ${MAX_LIST_PARTS_PAGES} pages`,
    );
  }

  public async completeMultipartUpload(
    key: string,
    uploadId: string,
    expectedPartCount: number,
    uploadedParts?: Array<{ ETag: string; PartNumber: number }>,
    expectedFile?: { partSize: number; size: number },
  ) {
    const parts: Array<{ ETag: string; PartNumber: number; Size?: number }> =
      uploadedParts && !expectedFile ? [...uploadedParts] : [];

    if (!uploadedParts || expectedFile)
      parts.push(...(await this.listMultipartParts(key, uploadId)));

    parts.sort((a, b) => a.PartNumber - b.PartNumber);
    const hasAllParts =
      parts.length === expectedPartCount &&
      parts.every((part, index) => part.PartNumber === index + 1);

    if (!hasAllParts) {
      throw new Error(
        `S3 multipart upload ${uploadId} has ${parts.length}/${expectedPartCount} parts`,
      );
    }

    if (expectedFile) {
      const hasExpectedSizes = parts.every((part, index) => {
        const expectedSize =
          index === expectedPartCount - 1
            ? expectedFile.size - expectedFile.partSize * (expectedPartCount - 1)
            : expectedFile.partSize;
        return part.Size === expectedSize;
      });

      if (!hasExpectedSizes) {
        throw new Error(`S3 multipart upload ${uploadId} has an unexpected part size`);
      }
    }

    return this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        MultipartUpload: {
          Parts: parts.map(({ ETag, PartNumber }) => ({ ETag, PartNumber })),
        },
        UploadId: uploadId,
      }),
    );
  }

  public async abortMultipartUpload(key: string, uploadId: string) {
    return this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  public async createPreSignedUrlForPreview(key: string, expiresIn?: number): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    return getSignedUrl(this.presignClient, command, {
      expiresIn: expiresIn ?? fileEnv.S3_PREVIEW_URL_EXPIRE_IN,
    });
  }

  public async createPreSignedUrlForDownload(
    key: string,
    fileName: string,
    expiresIn?: number,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeContentDispositionFilename(fileName)}`,
    });

    return getSignedUrl(this.presignClient, command, {
      expiresIn: expiresIn ?? fileEnv.S3_PREVIEW_URL_EXPIRE_IN,
    });
  }

  /**
   * Upload buffer with specified content type
   */
  public async uploadBuffer(
    path: string,
    buffer: Buffer,
    contentType?: string,
    cacheControl?: string,
    /**
     * `abortSignal` cancels an upload whose result the caller no longer wants
     * written. `ifMatch` makes the write conditional on the stored object still
     * having that ETag, so a caller holding a cached copy cannot overwrite a
     * newer one; the store answers 412 instead.
     */
    options?: {
      abortSignal?: AbortSignal;
      ifMatch?: string;
      /** Never grant public read, even when S3_SET_ACL makes uploads public (e.g. data exports). */
      private?: boolean;
    },
  ) {
    const command = new PutObjectCommand({
      ACL: this.setAcl && !options?.private ? 'public-read' : undefined,
      Body: buffer,
      Bucket: this.bucket,
      CacheControl: cacheControl,
      ContentType: contentType,
      IfMatch: options?.ifMatch,
      Key: path,
    });

    return this.client.send(command, { abortSignal: options?.abortSignal });
  }

  /**
   * Upload content produced piece by piece, holding at most one part in memory.
   *
   * Content that fits in one part is sent with a single PutObject. Larger
   * content goes up as a multipart upload while `chunks` is still being
   * produced; the next chunk is only pulled once the previous part is stored.
   * On any failure, including a failure of `chunks` itself, the multipart
   * upload is aborted so no partial object is left behind.
   */
  public async uploadStream(
    path: string,
    chunks: AsyncIterable<string | Uint8Array>,
    contentType?: string,
    options?: {
      abortSignal?: AbortSignal;
      /** Mainly for tests; parts below 5 MiB are rejected by S3. */
      partSize?: number;
      /** Never grant public read, even when S3_SET_ACL makes uploads public (e.g. data exports). */
      private?: boolean;
    },
  ): Promise<ObjectVersion & { size: number }> {
    const partSize = options?.partSize ?? STREAM_UPLOAD_PART_SIZE;
    const abortSignal = options?.abortSignal;
    const parts: Array<{ ETag: string; PartNumber: number }> = [];
    let creation: Promise<string> | undefined;
    let uploadId: string | undefined;
    const pending: Buffer[] = [];
    let pendingBytes = 0;
    let size = 0;

    const uploadPart = async (body: Buffer) => {
      if (!uploadId) {
        abortSignal?.throwIfAborted();
        creation = this.createMultipartUpload(path, contentType, {
          abortSignal,
          private: options?.private,
        });
        uploadId = await raceAbort(creation, abortSignal);
      }
      const PartNumber = parts.length + 1;
      const { ETag } = await this.client.send(
        new UploadPartCommand({
          Body: body,
          Bucket: this.bucket,
          Key: path,
          PartNumber,
          UploadId: uploadId,
        }),
        { abortSignal },
      );
      if (!ETag) throw new Error(`S3 did not return an ETag for part ${PartNumber} of ${path}`);
      parts.push({ ETag, PartNumber });
    };

    const iterator = chunks[Symbol.asyncIterator]();
    try {
      while (true) {
        // Raced against the signal so a producer stuck on a slow query cannot
        // keep an aborted upload, and its stored parts, alive.
        const next = await raceAbort(iterator.next(), abortSignal);
        if (next.done) break;

        const chunk = next.value;
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
        if (buffer.byteLength === 0) continue;

        size += buffer.byteLength;
        pending.push(buffer);
        pendingBytes += buffer.byteLength;

        // Each part copies only its own bytes; the rest of a chunk larger than
        // a part stays a view into that chunk instead of being copied again.
        while (pendingBytes >= partSize) {
          const pieces: Buffer[] = [];
          let taken = 0;
          while (taken < partSize) {
            const head = pending[0];
            const take = Math.min(head.byteLength, partSize - taken);
            pieces.push(head.subarray(0, take));
            taken += take;
            if (take === head.byteLength) pending.shift();
            else pending[0] = head.subarray(take);
          }
          pendingBytes -= partSize;
          await uploadPart(Buffer.concat(pieces, partSize));
        }
      }
      abortSignal?.throwIfAborted();

      const last = Buffer.concat(pending, pendingBytes);
      if (!uploadId) {
        const uploaded = await this.uploadBuffer(path, last, contentType, undefined, {
          abortSignal,
          private: options?.private,
        });
        return { size, versionId: uploaded?.VersionId, etag: uploaded?.ETag };
      }

      if (last.byteLength > 0) await uploadPart(last);
      const uploaded = await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: path,
          MultipartUpload: { Parts: parts },
          UploadId: uploadId,
        }),
        { abortSignal },
      );
      return { size, versionId: uploaded?.VersionId, etag: uploaded?.ETag };
    } catch (error) {
      // Not awaited: a producer suspended on a pending query only finishes
      // after that query does.
      iterator.return?.().catch(() => {});
      const abortUpload = (id: string) =>
        this.abortMultipartUpload(path, id).catch((cleanupError) => {
          console.error('[S3] Failed to abort multipart upload', cleanupError);
        });
      if (uploadId) {
        await abortUpload(uploadId);
      } else if (creation && abortSignal?.aborted) {
        // The transport may return an ID after cancellation. Clean it up without
        // keeping the caller blocked on the original request.
        void creation.then(abortUpload, () => undefined);
      }
      throw error;
    }
  }

  public async uploadContent(path: string, content: string) {
    const command = new PutObjectCommand({
      ACL: this.setAcl ? 'public-read' : undefined,
      Body: content,
      Bucket: this.bucket,
      Key: path,
    });

    return this.client.send(command);
  }

  /**
   * Upload media file (images only) with long-term cache
   */
  public async uploadMedia(key: string, buffer: Buffer) {
    const contentType = mime.getType(key) || 'application/octet-stream';
    const command = new PutObjectCommand({
      ACL: this.setAcl ? 'public-read' : undefined,
      Body: buffer,
      Bucket: this.bucket,
      CacheControl: `public, max-age=${YEAR}`,
      ContentType: contentType,
      Key: key,
    });

    await this.client.send(command);
  }
}

export class FileS3 extends S3 {
  constructor() {
    super(fileEnv.S3_ACCESS_KEY_ID, fileEnv.S3_SECRET_ACCESS_KEY, fileEnv.S3_ENDPOINT, {
      bucket: fileEnv.S3_BUCKET,
      forcePathStyle: fileEnv.S3_ENABLE_PATH_STYLE,
      internalEndpoint: fileEnv.S3_INTERNAL_ENDPOINT,
      region: fileEnv.S3_REGION,
      setAcl: fileEnv.S3_SET_ACL,
    });
  }
}
