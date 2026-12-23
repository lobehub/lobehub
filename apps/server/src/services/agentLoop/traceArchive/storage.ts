import { FileS3, S3 } from '@/server/modules/S3';

export interface TraceObjects {
  getFileByteArray: (key: string, options?: { maxBytes?: number }) => Promise<Uint8Array>;
}

export interface SignedObjects extends TraceObjects {
  createPreSignedUrlForPreview: (key: string, expiresIn?: number) => Promise<string>;
}

export interface SnapshotObjects extends SignedObjects {
  exists: (key: string) => Promise<boolean>;
}

export interface RecordingObjects extends SignedObjects {
  listFileKeys: (prefix: string, limit?: number, startAfter?: string) => Promise<string[]>;
}

/** Where Go puts traces. */
export interface TraceStores {
  /** Segments of turns that go on or ended recently. Absent when no such bucket is configured. */
  recordings?: RecordingObjects;
  /** Finished traces, in the bucket and under the names of the previous engine. */
  snapshots: SnapshotObjects;
}

/** An object that is gone or damaged. Trying again does not help. */
export class TraceObjectLost extends Error {}

const prefix = 'LOOP_TRACE_S3_';
const settings = ['ENDPOINT', 'REGION', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'] as const;

function recordings(env: Record<string, string | undefined>) {
  const [endpoint, region, bucket, accessKeyId, secretAccessKey] = settings.map(
    (name) => env[prefix + name],
  );
  // A part of the settings is a mistake, which the client reports.
  if (!(endpoint || region || bucket || accessKeyId || secretAccessKey)) return;
  return new S3(accessKeyId, secretAccessKey, endpoint, {
    bucket,
    forcePathStyle: /^(?:1|t|true)$/i.test(env[prefix + 'ENABLE_PATH_STYLE'] ?? ''),
    region,
  });
}

const isMissing = (error: unknown) =>
  error instanceof Error &&
  (error.name === 'NoSuchKey' ||
    error.name === 'NotFound' ||
    // A missing bucket answers with 404 as well, and is a mistake of the operator.
    (error.name !== 'NoSuchBucket' &&
      (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404));

class Snapshots extends FileS3 {
  async exists(key: string) {
    try {
      await this.getFileMetadata(key);
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
}

export const loopTraceStores = (
  env: Record<string, string | undefined> = process.env,
): TraceStores => ({ recordings: recordings(env), snapshots: new Snapshots() });

/** @returns undefined for an object that does not exist. */
export async function readObject(objects: TraceObjects, key: string, maxBytes: number) {
  try {
    return await objects.getFileByteArray(key, { maxBytes });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
}
