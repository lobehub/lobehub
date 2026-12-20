import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import { Code, ConnectError } from '@connectrpc/connect';

import type { Receipt } from '@/server/modules/AgentLoop/proto/action_pb';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import type { FileS3 } from '@/server/modules/S3';
import { objectIo } from '@/server/utils/loopHostObservation';

import { type Scope, sha256 } from '../state';

export type Store = Pick<FileS3, 'getFileByteArray' | 'uploadBuffer' | 'deleteFile'>;
/** Only the identity and size authenticated by the encrypted object. */
export type ResultLocator = Readonly<{
  deploymentId: string;
  digest: string;
  id: string;
  scope: string;
  size: number;
}>;
export type Owner = Scope & { sourceDeletedAt?: Date | null; topicId?: string | null };

export const maxBytes = 8 * 1024 * 1024;
const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);
const maxEncoded = maxBytes + 65536;

export function resultScope(owner: Owner, receipt: Receipt) {
  return sha256(
    JSON.stringify([
      owner.userId,
      owner.workspaceId ?? null,
      owner.topicId ?? null,
      receipt.actionId,
      receipt.dispatchId,
      receipt.receiptId,
    ]),
  );
}

export function objectKey(job: ResultLocator) {
  if (
    !/^[a-f0-9]{64}$/.test(job.scope) ||
    !/^[a-f0-9]{64}$/.test(job.digest) ||
    !/^[\w-]{1,80}$/.test(job.deploymentId)
  )
    unavailable();
  return ['loop/results/v1', job.deploymentId, job.scope, job.digest, job.id + '.zst.enc'].join(
    '/',
  );
}

export function unavailable(): never {
  throw new ConnectError('TOOL_RESULT_UNAVAILABLE', Code.Unavailable);
}

function verify(job: ResultLocator, receipt: Receipt, owner: Owner) {
  if (
    job.scope !== resultScope(owner, receipt) ||
    job.size <= 0 ||
    job.size > maxBytes ||
    job.digest !== Buffer.from(receipt.resultDigest).toString('hex')
  )
    unavailable();
}

// A copy of a different valid object cannot satisfy this binding. The path,
// compression revision and byte count are authenticated alongside the ciphertext.
function binding(job: ResultLocator) {
  return objectKey(job) + '\n' + job.size + '\n';
}

export async function restoreObject(
  store: Store,
  job: ResultLocator,
  receipt: Receipt,
  owner: Owner,
  options?: { verifying?: boolean; signal?: AbortSignal },
) {
  verify(job, receipt, owner);
  try {
    const data = await objectIo(
      options?.verifying ? 'result.verify' : 'result.download',
      () =>
        store.getFileByteArray(objectKey(job), {
          maxBytes: maxEncoded,
          abortSignal: options?.signal ?? AbortSignal.timeout(10_000),
        }),
      (data) => data.byteLength,
    );
    if (data.byteLength > maxEncoded) unavailable();
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    const packed = await vault.decryptObject(data, binding(job));
    const bytes = await decompress(packed, {
      maxOutputLength: job.size,
    });
    if (bytes.length !== job.size || sha256(bytes) !== job.digest) unavailable();
    return bytes.toString('utf8');
  } catch {
    unavailable();
  }
}

export async function persistObject(
  store: Store,
  job: ResultLocator,
  receipt: Receipt,
  owner: Owner,
) {
  verify(job, receipt, owner);
  const bytes = Buffer.from(receipt.resultJson);
  if (bytes.length !== job.size || sha256(bytes) !== job.digest) unavailable();
  const packed = await compress(bytes);
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  const body = await vault.encryptObject(packed, binding(job));
  if (body.length > maxEncoded) unavailable();
  try {
    await objectIo(
      'result.upload',
      () =>
        store.uploadBuffer(objectKey(job), body, 'application/octet-stream', 'private, no-store', {
          private: true,
          ifNoneMatch: '*',
          abortSignal: AbortSignal.timeout(30_000),
        }),
      () => body.byteLength,
    );
  } catch (error) {
    // PUT may have succeeded before a process exit or acknowledgement loss.
    // Only a verified object can be bound after a conditional-write conflict.
    if (!(error instanceof Error) || error.name !== 'PreconditionFailed') throw error;
  }
  await restoreObject(store, job, receipt, owner, { verifying: true });
}
