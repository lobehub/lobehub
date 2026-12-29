/**
 * One-line warnings for single allocations big enough to matter to the server
 * process's memory (a whole stored file, a base64 copy of a remote video, a
 * serialized trace). After a heap OOM the crash log does not say which request
 * allocated the last big block; these lines do.
 *
 * The line is JSON so log search can filter on `event`. It carries the
 * operation, sizes, the process's memory at that moment and a few caller
 * frames, never the bytes or the object key.
 */

const MiB = 1024 * 1024;

/** Allocations at or above this size are logged. */
export const LARGE_ALLOCATION_WARN_BYTES = 64 * MiB;

/**
 * Default cap for downloading a remote binary (image, audio, video) into memory
 * to inline it as base64. Above every provider's inline request limit, so it
 * only stops downloads that the provider would reject anyway.
 */
export const DEFAULT_REMOTE_BINARY_MAX_BYTES = 100 * MiB;

export const LARGE_ALLOCATION_EVENT = 'memory.large_allocation';

export interface LargeAllocationInfo {
  /** Size of the allocation, or the declared size of what was refused. */
  bytes: number;
  /** The cap in force, when there is one. */
  limitBytes?: number;
  /** Which operation allocates, e.g. `s3.getFileByteArray`, `asr.transcribe`. */
  op: string;
  /** True when the allocation was refused because it exceeded `limitBytes`. */
  rejected?: boolean;
}

/** Frames of the caller, without this module and Node internals. */
const callerFrames = (): string[] | undefined => {
  const stack = new Error('caller').stack;
  if (!stack) return undefined;
  return stack
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at ') && !line.includes('largeAllocation'))
    .filter((line) => !line.includes('node:internal') && !line.includes('node_modules'))
    .slice(0, 5);
};

const memoryUsage = (): { heapUsedBytes?: number; rssBytes?: number } => {
  try {
    if (typeof process === 'undefined' || typeof process.memoryUsage !== 'function') return {};
    const { heapUsed, rss } = process.memoryUsage();
    return { heapUsedBytes: heapUsed, rssBytes: rss };
  } catch {
    return {};
  }
};

/**
 * Log a warning when `bytes` reaches {@link LARGE_ALLOCATION_WARN_BYTES}, or
 * whenever an allocation was refused for exceeding its cap.
 *
 * Returns whether a line was written.
 */
export const reportLargeAllocation = (info: LargeAllocationInfo): boolean => {
  if (!info.rejected && !(info.bytes >= LARGE_ALLOCATION_WARN_BYTES)) return false;

  console.warn(
    JSON.stringify({
      bytes: info.bytes,
      event: LARGE_ALLOCATION_EVENT,
      limitBytes: info.limitBytes,
      op: info.op,
      rejected: info.rejected ?? false,
      ...memoryUsage(),
      callers: callerFrames(),
    }),
  );
  return true;
};
