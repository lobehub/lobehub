import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

function denied(): never {
  throw new Error('File version changed or could not be verified. Request a new approval.');
}

export const isDeviceFileWrite = (api: string) =>
  api === 'writeFile' || api === 'editFile' || api === 'moveFiles';

export function assertFileGrant(api: string, args: unknown) {
  if (!isDeviceFileWrite(api)) return;
  if (
    !args ||
    typeof args !== 'object' ||
    !('__loopDirectory' in args) ||
    !args.__loopDirectory ||
    typeof args.__loopDirectory !== 'object' ||
    !('resourceVersion' in args.__loopDirectory) ||
    typeof args.__loopDirectory.resourceVersion !== 'string' ||
    !/^[a-f0-9]{64}$/.test(args.__loopDirectory.resourceVersion)
  )
    denied();
}

function identity(info: BigIntStats) {
  return [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join(':');
}

type FileRecord = { digest: string; identity: string | null };
type Guard = (file: string) => Promise<string | null>;
const permission = new AsyncLocalStorage<Guard>();

/** Recheck the physical path after waiting on a file lock and before committing
 * a mutation. A null identity authorizes creation only, never replacement. */
export async function checkFileMutation(file: string) {
  const guard = permission.getStore();
  if (!guard) return;
  try {
    return await guard(file);
  } catch {
    return denied();
  }
}

async function statTarget(file: string) {
  const info = await lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (info && !info.isFile() && !info.isDirectory()) denied();
  return info;
}

/** Only the combined digest leaves the device. File contents are streamed
 * locally and checked on the same descriptor before and after hashing. */
async function capture(file: string): Promise<FileRecord> {
  const info = await statTarget(file);
  if (!info) return { digest: 'absent', identity: null };
  const id = identity(info);
  if (info.isDirectory()) return { digest: 'directory', identity: id };
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (identity(await handle.stat({ bigint: true })) !== id) denied();
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let remaining = info.size;
    while (remaining > 0n) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(Number(remaining), buffer.length),
        null,
      );
      if (!bytesRead) denied();
      hash.update(buffer.subarray(0, bytesRead));
      remaining -= BigInt(bytesRead);
    }
    if (identity(await handle.stat({ bigint: true })) !== id) denied();
    return { digest: hash.digest('hex'), identity: id };
  } finally {
    await handle.close();
  }
}

export async function fileVersion(
  api: string,
  args: Record<string, unknown>,
  scope: string,
  checkPath: (file: string) => Promise<unknown>,
) {
  let files: string[];
  if (api === 'moveFiles') {
    if (!Array.isArray(args.items) || !args.items.length || args.items.length > 32) return denied();
    files = args.items.flatMap(({ oldPath, newPath }) => [oldPath, newPath]);
  } else if (api === 'writeFile' || api === 'editFile') {
    files = [String(api === 'writeFile' ? args.path : args.file_path)];
  } else return denied();

  const scopeId = async () => {
    const dir = await lstat(scope, { bigint: true });
    if (!dir.isDirectory()) return denied();
    return [dir.dev, dir.ino, dir.birthtimeNs].join(':');
  };
  const directory = await scopeId();
  const records = new Map<string, FileRecord>();
  for (const file of files) {
    await checkPath(file);
    if (file === scope || records.has(file)) return denied();
    const current = await capture(file);
    if (api !== 'moveFiles' && current.digest === 'directory') return denied();
    records.set(file, current);
  }
  const resourceVersion = createHash('sha256')
    .update(JSON.stringify(['device.file.v1', api, scope, directory, [...records]]))
    .digest('hex');
  const verify: Guard = async (file) => {
    const record = records.get(file);
    if (!record || (await scopeId()) !== directory) return denied();
    await checkPath(file);
    const current = await statTarget(file);
    if ((current ? identity(current) : null) !== record.identity) return denied();
    return record.identity;
  };
  for (const file of files) await verify(file);
  return {
    resourceVersion,
    run: <T>(version: unknown, execute: () => Promise<T>) => {
      if (version !== resourceVersion) return denied();
      return permission.run(verify, execute);
    },
  };
}
