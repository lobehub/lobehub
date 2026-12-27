import {
  type ConditionalGetClient,
  getManyIfChanged,
  hashRedisValue,
} from '@/server/modules/Redis';

interface Entry {
  /** When Redis last confirmed the key held `value` (sent time of the write or read). */
  confirmedAt: number;
  hash: string;
  value: string;
}

/** Least-recently-used map of strings, bounded by their total length in UTF-16 code units. */
export class StringLru<E extends { value: string }> {
  private readonly entries = new Map<string, E>();
  private chars = 0;

  constructor(private readonly maxChars: number) {}

  get(key: string): E | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: E) {
    this.delete(key);
    this.entries.set(key, entry);
    this.chars += entry.value.length;
    while (this.chars > this.maxChars && this.entries.size > 1)
      this.delete(this.entries.keys().next().value!);
  }

  delete(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.chars -= entry.value.length;
  }
}

export interface ValidatedCacheOptions {
  /**
   * Bound on the cached values' total length in UTF-16 code units (`String.length`), so the
   * heap cost stays under twice this many bytes even for CJK text.
   */
  maxChars: number;
  /** Renews each key a read finds to this TTL. */
  renewTtlSeconds?: number;
  /**
   * A cached value is served without asking Redis until this long after Redis last confirmed
   * it; then the next read confirms it again. 0 confirms on every read. Keep it below the keys'
   * TTL so a key that expired and was recreated is never served from here.
   */
  revalidateAfterMs: number;
}

export interface ValidatedCache {
  /** Drops the cached copy, for example after learning another writer replaced the key. */
  forget: (key: string) => void;
  /**
   * The cached value if Redis confirmed it within `maxAgeMs`, without contacting Redis. For
   * fallbacks while Redis is unreachable.
   */
  peek: (key: string, maxAgeMs: number) => string | undefined;
  /**
   * Values of `keys` that exist. Copies Redis confirmed within `revalidateAfterMs` come from
   * this process; the rest are confirmed or downloaded in one round trip, which re-sends only
   * values that changed. Throws when Redis fails.
   */
  read: (client: ConditionalGetClient, keys: string[]) => Promise<Map<string, string>>;
  /**
   * Records a value this process just wrote to `key`. Pass the time taken before sending the
   * write, so the entry never outlives the TTL Redis starts counting later.
   */
  remember: (key: string, value: string, confirmedAt?: number) => void;
}

/**
 * Process-local copy of large Redis string values, validated against Redis by content hash.
 * Each read either serves a recently confirmed copy or asks Redis whether the value changed,
 * so an unchanged value is never downloaded twice by the same process. Fits values that
 * rarely change between reads: write-once snapshots, or a blob this process wrote itself and
 * reads back on its next step.
 */
export const createValidatedCache = (options: ValidatedCacheOptions): ValidatedCache => {
  const lru = new StringLru<Entry>(options.maxChars);

  /**
   * Keys a caller remembered or forgot while a read was in flight, with the sequence number of
   * that change. A read that started earlier must not write its older answer over them, for
   * example a blob this process saved while the read was confirming the previous version. Only
   * kept while reads are in flight, so it never grows with the cache.
   */
  const changedDuringReads = new Map<string, number>();
  let sequence = 0;
  let readsInFlight = 0;

  const store = (key: string, value: string, confirmedAt: number, hash: string) =>
    lru.set(key, { confirmedAt, hash, value });

  const noteChange = (key: string) => {
    if (readsInFlight) changedDuringReads.set(key, ++sequence);
  };

  return {
    forget(key) {
      noteChange(key);
      lru.delete(key);
    },

    peek(key, maxAgeMs) {
      const entry = lru.get(key);
      return entry && Date.now() - entry.confirmedAt < maxAgeMs ? entry.value : undefined;
    },

    async read(client, keys) {
      const values = new Map<string, string>();
      /** Captured now: a concurrent write, read or eviction may drop the entry meanwhile. */
      const stale: { entry?: Entry; key: string }[] = [];
      for (const key of new Set(keys)) {
        const entry = lru.get(key);
        if (entry && Date.now() - entry.confirmedAt < options.revalidateAfterMs)
          values.set(key, entry.value);
        else stale.push({ entry, key });
      }
      if (!stale.length) return values;

      // Stamped before sending, so an entry never outlives the TTL Redis starts counting later.
      const sentAt = Date.now();
      const startedAt = sequence;
      readsInFlight++;
      try {
        const { degraded, results } = await getManyIfChanged(
          client,
          stale.map(({ entry, key }) => ({ key, knownHash: entry?.hash })),
          { expireSeconds: options.renewTtlSeconds },
        );
        results.forEach((result, index) => {
          const { entry, key } = stale[index];
          if (result.status !== 'missing')
            values.set(key, result.status === 'unchanged' ? entry!.value : result.value);
          // A newer local write or forget wins over this answer.
          if ((changedDuringReads.get(key) ?? 0) > startedAt) return;
          // A degraded read confirmed no renewal: serve the value, but confirm it again next time.
          if (result.status === 'missing' || degraded) lru.delete(key);
          else store(key, values.get(key)!, sentAt, result.hash);
        });
        return values;
      } finally {
        if (--readsInFlight === 0) changedDuringReads.clear();
      }
    },

    remember(key, value, confirmedAt = Date.now()) {
      noteChange(key);
      store(key, value, confirmedAt, hashRedisValue(value));
    },
  };
};
