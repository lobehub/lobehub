import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import type { AgentTraceArchive } from '@lobechat/types';
import pMap from 'p-map';

import type { AgentSignalTraceEvent } from '@/server/services/agentSignal/observability/traceEvents';

import { digest, type encodeBatch, type Step, type TraceObjects } from './codec';
import { PoolIntegrityError, type PoolLink } from './pool';

type StepEntry = ReturnType<typeof encodeBatch>['entries'][number];
type Leaf = Record<number, StepEntry>;
type Links = Record<number, PoolLink>;
type Hashes = Record<number, string>;
type Page = Leaf | Links | Hashes;
export type TerminalSignalEvent =
  | AgentSignalTraceEvent
  | {
      type: 'loop.signal.unknown';
      timestamp: number;
      data: Record<string, never>;
    };
type Document = {
  format: 2;
  archive: AgentTraceArchive;
  pages: Hashes;
  links: Hashes;
  versions: Hashes;
  completion?: { seq: number; events: TerminalSignalEvent[] };
};
const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);
const pageSize = 32;
const versionSize = 128;
const maxBytes = 32 * 1024 * 1024;
const hash = /^[a-f0-9]{64}$/;
const first = (n: number, width = pageSize) => 1 + Math.floor((n - 1) / width) * width;

const keyFor = (prefix: string, ref: string) => {
  if (!hash.test(ref)) throw new PoolIntegrityError();
  return prefix + 'directory-' + ref + '.json.zst';
};
async function fetchObject<T>(objects: TraceObjects, root: string, ref: string): Promise<T> {
  const bytes = await objects.getFileByteArray(keyFor(root, ref), { maxBytes: maxBytes + 65536 });
  const body = await decompress(bytes, { maxOutputLength: maxBytes });
  if (digest(body) !== ref) throw new PoolIntegrityError();
  return JSON.parse(body.toString('utf8'));
}

/** Only immutable objects live under the private tenant prefix. A root cannot
 * be made visible by uploading files. The host must CAS the previous digest
 * after checking the source, epoch, policy and retention again. */
export class TraceManifest {
  private leaves = new Map<number, Promise<Leaf>>();
  private changed = new Set<number>();
  private selectedLeaves = new Set<number>();
  private dirtyLinks = new Map<number, Links>();
  private constructor(
    readonly objects: TraceObjects,
    readonly root: string,
    private body: Document,
    readonly previous?: string,
  ) {}

  get archive() {
    return this.body.archive;
  }

  // A producer may have already released its original final batch. Publish
  // the host-owned completion on a new immutable root without rewriting its
  // digest, or making a replay of that batch conflict with the new revision.
  attachCompletion(seq: number, events: TerminalSignalEvent[]) {
    const prior = this.body.completion;
    if (prior) {
      if (prior.seq !== seq || JSON.stringify(prior.events) !== JSON.stringify(events))
        throw new PoolIntegrityError();
      return false;
    }
    this.body.completion = { seq, events };
    return true;
  }

  withCompletion(step: Step): Step {
    const extra = this.body.completion;
    if (!extra || extra.seq !== step.stepIndex + 1) return step;
    return { ...step, events: [...(step.events ?? []), ...extra.events] };
  }

  static empty(objects: TraceObjects, root: string, archive: AgentTraceArchive) {
    return new TraceManifest(objects, root, {
      format: 2,
      archive,
      pages: {},
      links: {},
      versions: {},
    });
  }
  static async open(
    objects: TraceObjects,
    root: string,
    ref: string,
    id: string,
    revision: number,
  ) {
    const body = await fetchObject<Document>(objects, root, ref);
    if (body.format !== 2 || body.archive.operationId !== id || body.archive.revision !== revision)
      throw new PoolIntegrityError();
    body.archive.expiresAt = new Date(body.archive.expiresAt);
    if (body.archive.retryAt) body.archive.retryAt = new Date(body.archive.retryAt);
    return new TraceManifest(objects, root, body, ref);
  }
  async at(revision: number) {
    const { archive, versions } = this.body;
    if (revision === archive.revision) return this;
    if (!Number.isSafeInteger(revision) || revision <= 0 || revision > archive.revision)
      throw new PoolIntegrityError();
    const page = await fetchObject<Hashes>(
      this.objects,
      this.root,
      versions[first(revision, versionSize)],
    );
    return TraceManifest.open(
      this.objects,
      this.root,
      page[revision],
      archive.operationId,
      revision,
    );
  }
  private async put(data: Page | Document) {
    const body = Buffer.from(JSON.stringify(data));
    if (body.length > maxBytes) throw new PoolIntegrityError();
    const id = digest(body);
    await this.objects.uploadBuffer(
      keyFor(this.root, id),
      await compress(body),
      'application/zstd',
      'private, no-store',
      { private: true },
    );
    // A write acknowledgement with missing or corrupt bytes is not a commit.
    await fetchObject(this.objects, this.root, id);
    return id;
  }
  private leaf(n: number) {
    const base = first(n);
    const existing = this.leaves.get(base);
    if (existing) return existing;
    const ref = this.body.pages[base];
    const page = ref
      ? fetchObject<Leaf>(this.objects, this.root, ref)
      : Promise.resolve({} as Leaf);
    this.leaves.set(base, page);
    // An export streams all leaves. Do not keep the full context index resident.
    if (this.leaves.size > 12)
      for (const entry of this.leaves.keys()) {
        if (entry !== base && !this.changed.has(entry) && !this.selectedLeaves.has(entry)) {
          this.leaves.delete(entry);
          break;
        }
      }
    return page;
  }
  // Keep the target and optional comparison inside the same 12-leaf budget
  // while their older dependencies are visited in sequence order.
  async selection(indices: number[]) {
    if (indices.length > 2) throw new PoolIntegrityError();
    this.selectedLeaves = new Set(indices.map((n) => first(n)));
    const entries = await this.entries(indices);
    if (entries.length !== indices.length) throw new PoolIntegrityError();
    return entries;
  }

  async entries(indices: number[]) {
    const pages = new Map<number, Leaf>();
    await pMap(
      new Set(indices.map((n) => first(n))),
      async (n) => {
        pages.set(n, await this.leaf(n));
      },
      { concurrency: 4 },
    );
    return indices.flatMap((n) => {
      const entry = pages.get(first(n))?.[n];
      if (!entry) return [];
      if (
        entry.seq !== n ||
        entry.operationId !== this.archive.operationId ||
        !entry.objectKey.startsWith(this.root) ||
        !/^[a-f0-9]{64}\.zst$/.test(entry.objectKey.slice(this.root.length))
      )
        throw new PoolIntegrityError();
      return [
        {
          ...entry,
          startedAt: new Date(entry.startedAt),
          completedAt: new Date(entry.completedAt),
        },
      ];
    });
  }
  async range(start: number, end: number) {
    if (end - start > 511) throw new PoolIntegrityError();
    return this.entries(Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i));
  }
  async insert(entries: StepEntry[]) {
    for (const entry of entries) {
      this.changed.add(first(entry.seq));
      (await this.leaf(entry.seq))[entry.seq] = entry;
    }
  }
  async covered(from: number, received: number) {
    let seq = from;
    while (seq < received) {
      const page = await this.leaf(seq + 1);
      if (!page[seq + 1]) break;
      seq++;
    }
    return seq;
  }
  async links(header: number) {
    const key = this.body.links[header];
    if (key) return fetchObject<Links>(this.objects, this.root, key);
  }
  addLinks(header: number, links: Links) {
    this.dirtyLinks.set(header, links);
  }

  async save(archive: AgentTraceArchive) {
    if (archive.revision !== this.archive.revision + 1) throw new PoolIntegrityError();
    const { pages, links, versions } = this.body;
    // The version directory stores the previous published root, never a
    // speculative upload. A failed CAS leaves only TTL-bounded orphan bytes.
    if (this.previous) {
      const prev = this.archive.revision;
      const base = first(prev, versionSize);
      const page = versions[base]
        ? await fetchObject<Hashes>(this.objects, this.root, versions[base])
        : {};
      versions[base] = await this.put({ ...page, [prev]: this.previous });
    }
    await pMap(
      this.changed,
      async (n) => {
        pages[n] = await this.put(await this.leaf(n));
      },
      { concurrency: 3 },
    );
    await pMap(
      this.dirtyLinks,
      async ([n, page]) => {
        links[n] = await this.put(page);
      },
      { concurrency: 3 },
    );
    return this.put({ ...this.body, archive });
  }
}
