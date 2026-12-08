import { createHash } from 'node:crypto';

/**
 * Store the parts of a persisted agent state that do not change from step to step once, by content.
 *
 * The state blob is rewritten at every step and read back at the next one. Most of its bytes are
 * parts fixed when the operation starts (`world`, `initialContext`, the tool set) or pinned for many
 * steps (the document, skill and sandbox snapshots in `binding`, re-pinned only on the first step
 * and after a history compression). Each such part is stored under the SHA-1 of its JSON, and the
 * blob records only the hash under {@link PARTS_MARKER_KEY}. A save writes a part only when Redis
 * does not hold that content yet, so later steps, and other operations of the same agent with an
 * identical part, write nothing for it. A load reads only the parts this process has not seen.
 */

/** Persist-only record of the parts stored by hash, keyed by dotted path. Never on a live state. */
export const PARTS_MARKER_KEY = '__parts';

/** Paths of the parts stored by hash. A path whose value is absent is left alone. */
const PART_PATHS: readonly (readonly string[])[] = [
  ['operationToolSet'],
  ['world'],
  ['initialContext'],
  ['binding', 'agentDocumentIndex'],
  ['binding', 'skillIndex'],
  ['binding', 'sandboxContext'],
];

type LooseState = Record<string, any>;

export const hashStatePart = (json: string) => createHash('sha1').update(json).digest('hex');

export interface SplitState {
  /** The state without its parts, plus the marker. */
  blob: LooseState;
  /** JSON of each part, keyed by its hash. */
  parts: Map<string, string>;
}

/**
 * Move each part out of `state` into `parts`. Objects along a changed path are cloned; `state` is
 * never mutated.
 */
export const splitStateParts = (state: object): SplitState => {
  const blob: LooseState = { ...state };
  const parts = new Map<string, string>();
  const marker: Record<string, string> = {};

  for (const path of PART_PATHS) {
    const parentPath = path.slice(0, -1);
    const leaf = path.at(-1)!;
    let parent = blob;
    let reachable = true;
    for (const segment of parentPath) {
      const child = parent[segment];
      if (!child || typeof child !== 'object') {
        reachable = false;
        break;
      }
      parent[segment] = { ...child };
      parent = parent[segment];
    }
    if (!reachable || parent[leaf] === undefined) continue;

    const json = JSON.stringify(parent[leaf]);
    const hash = hashStatePart(json);
    parts.set(hash, json);
    marker[path.join('.')] = hash;
    delete parent[leaf];
  }

  if (Object.keys(marker).length > 0) blob[PARTS_MARKER_KEY] = marker;
  return { blob, parts };
};

/** Hashes a loaded blob refers to, empty for a blob saved with every part inline. */
export const partHashesOf = (blob: LooseState): string[] =>
  Object.values((blob[PARTS_MARKER_KEY] as Record<string, string> | undefined) ?? {});

/**
 * Put each part back into a loaded blob and drop the marker. Throws when a part is missing: a state
 * without its `world` or tool set would run the agent without its instructions or tools.
 */
export const attachStateParts = (blob: LooseState, jsonByHash: Map<string, string>): void => {
  const marker = blob[PARTS_MARKER_KEY] as Record<string, string> | undefined;
  if (!marker) return;
  delete blob[PARTS_MARKER_KEY];

  // Only the known paths are restored, so a marker key can never walk into an arbitrary property
  // such as `__proto__`.
  for (const path of PART_PATHS) {
    const dotted = path.join('.');
    const hash = marker[dotted];
    if (hash === undefined) continue;
    const json = jsonByHash.get(hash);
    if (json === undefined) throw new Error(`Agent state part ${dotted} (${hash}) is missing`);
    let parent = blob;
    for (const segment of path.slice(0, -1)) {
      parent[segment] ??= {};
      parent = parent[segment];
    }
    parent[path.at(-1)!] = JSON.parse(json);
  }
};

interface CachedPart {
  /** When this process last set or renewed the part's key to a full TTL; 0 if it only read it. */
  confirmedAt: number;
  json: string;
}

/**
 * Part JSON this process wrote or read, keyed by hash and bounded by total length. Content stored
 * under a hash never changes, so a read needs no revalidation. Whether Redis still holds the key is
 * a separate question, answered by {@link confirmedAt}: only a write or renewal fixes its expiry.
 */
export class StatePartCache {
  private readonly entries = new Map<string, CachedPart>();
  private chars = 0;

  constructor(private readonly maxChars: number) {}

  get(hash: string): string | undefined {
    const entry = this.entries.get(hash);
    if (!entry) return undefined;
    this.entries.delete(hash);
    this.entries.set(hash, entry);
    return entry.json;
  }

  /** When this process last set or renewed the key, 0 when unknown. */
  confirmedAt(hash: string): number {
    return this.entries.get(hash)?.confirmedAt ?? 0;
  }

  /** Cache a part read from Redis, keeping what is known about its expiry. */
  remember(hash: string, json: string): void {
    this.store(hash, { confirmedAt: this.confirmedAt(hash), json });
  }

  /** Cache a part whose key this process just set or renewed. */
  confirm(hash: string, json: string, at: number): void {
    this.store(hash, { confirmedAt: at, json });
  }

  clear(): void {
    this.entries.clear();
    this.chars = 0;
  }

  private store(hash: string, entry: CachedPart): void {
    const previous = this.entries.get(hash);
    if (previous) {
      this.entries.delete(hash);
      this.chars -= previous.json.length;
    }
    this.entries.set(hash, entry);
    this.chars += entry.json.length;
    // A single part larger than the bound stays until the next insert evicts it.
    for (const [oldest, value] of this.entries) {
      if (this.chars <= this.maxChars || oldest === hash) break;
      this.entries.delete(oldest);
      this.chars -= value.json.length;
    }
  }
}
