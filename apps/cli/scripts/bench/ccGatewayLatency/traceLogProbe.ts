/**
 * Watches a run's hetero trace log in the server's Redis while the turn runs,
 * so the `long` scenario can report how large it grew before finish deleted
 * it. Local runtimes only: pass the runtime's Redis URL in
 * `LOBEHUB_BENCH_TRACE_REDIS_URL` (env, so it stays out of argv). Uses Bun's
 * built-in client, so the bench has to run under Bun (`bun run bench:cc-gateway`).
 */

/** Mirrors `RedisKeys.agentTrace.heteroLog` under the server's key prefix. */
const traceLogKey = (prefix: string, operationId: string) =>
  `${prefix ? `${prefix}:` : ''}agentTrace:hetero_log:v1:${operationId}`;

export interface TraceLogPeak {
  peakBytes: number;
  peakEntries: number;
}

export interface TraceLogProbe {
  stop: () => Promise<TraceLogPeak>;
}

/**
 * Polls the list every `intervalMs`. Entries are only appended (RPUSH) until
 * finish deletes the key, so each poll reads just the new tail.
 */
export const startTraceLogProbe = async (
  redisUrl: string,
  operationId: string,
  { intervalMs = 200, prefix = 'lobechat' }: { intervalMs?: number; prefix?: string } = {},
): Promise<TraceLogProbe> => {
  // Typed here so the CLI does not need `bun-types` for a bench-only import.
  const { RedisClient } = (await import('bun' as string)) as {
    RedisClient: new (url: string) => {
      close: () => void;
      send: (command: string, args: string[]) => Promise<unknown>;
    };
  };
  const client = new RedisClient(redisUrl);
  const key = traceLogKey(prefix, operationId);
  const peak: TraceLogPeak = { peakBytes: 0, peakEntries: 0 };
  let seen = 0;
  let bytes = 0;
  let stopped = false;

  const poll = async () => {
    const length = Number(await client.send('LLEN', [key]));
    // Shorter than what was read: finish deleted the log, so it is past its peak.
    if (length <= seen) return;
    const entries = (await client.send('LRANGE', [key, String(seen), '-1'])) as string[];
    seen += entries.length;
    // Entries are base64 (see `heteroTraceLog.ts`), so string length is byte size.
    bytes += entries.reduce((total, entry) => total + entry.length, 0);
    peak.peakEntries = Math.max(peak.peakEntries, seen);
    peak.peakBytes = Math.max(peak.peakBytes, bytes);
  };

  const loop = (async () => {
    while (!stopped) {
      await poll().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  })();

  return {
    stop: async () => {
      stopped = true;
      await loop;
      client.close();
      return peak;
    },
  };
};
