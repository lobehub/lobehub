import pMap from 'p-map';

import type { AgentSignalTraceEvent } from '@/server/services/agentSignal/observability/traceEvents';

import { readVerified, type Step } from './codec';
import { PoolIntegrityError, type PoolLink, type SegmentSlice } from './pool';
import type { TraceObjects } from './storage';

type StepEntry = SegmentSlice & {
  completedAt: string;
  epoch: number;
  iterationNo: number;
  llmCallId: string | null;
  objectKey: string;
  operationId: string;
  poolIndex?: unknown;
  seq: number;
  startedAt: string;
  stepType: string;
};
type Leaf = Record<number, StepEntry>;
type Links = Record<number, PoolLink>;
type Hashes = Record<number, string>;
export type TerminalSignalEvent =
  | AgentSignalTraceEvent
  | {
      type: 'loop.signal.unknown';
      timestamp: number;
      data: Record<string, never>;
    };
/** Where one revision of a recording stands. */
export interface TraceArchive {
  cause: string | null;
  coveredSeq: number;
  deploymentId: string;
  epoch: number;
  expectedSeq: number | null;
  missingReason: string | null;
  operationId: string;
  receivedSeq: number;
  revision: number;
  state: string;
}
type Document = {
  format: 2;
  archive: TraceArchive;
  llmCallCount?: number;
  llmCallPages?: Hashes;
  pages: Hashes;
  links: Hashes;
  versions: Hashes;
  completion?: { seq: number; events: TerminalSignalEvent[] };
};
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
  const body = await readVerified(objects, keyFor(root, ref), ref, {
    compressed: maxBytes + 65_536,
    raw: maxBytes,
  });
  return JSON.parse(body.toString('utf8'));
}

/** One immutable revision of a recording. Keeps only the pages that the current
 * read needs. Every object is checked against the digest it is named after. */
export class TraceManifest {
  private leaves = new Map<number, Promise<Leaf>>();
  private selectedLeaves = new Set<number>();
  private constructor(
    readonly objects: TraceObjects,
    readonly root: string,
    private body: Document,
  ) {}

  get archive() {
    return this.body.archive;
  }

  withCompletion(step: Step): Step {
    const extra = this.body.completion;
    if (!extra || extra.seq !== step.stepIndex + 1) return step;
    return { ...step, events: [...(step.events ?? []), ...extra.events] };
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
    return new TraceManifest(objects, root, body);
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
        if (entry !== base && !this.selectedLeaves.has(entry)) {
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
  // Model calls have a one-based cursor of their own. There can be more of them
  // than steps: retries and summaries count, and so do calls of a worker that
  // died. Missing observations leave holes.
  async llmCallPage(offset: number, limit: number) {
    const { llmCallCount: count, llmCallPages: pages } = this.body;
    const rows: unknown[] = [];
    if (count === undefined || !pages) return { rows };
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new PoolIntegrityError();
    const end = Math.min(count, offset + limit);
    for (let n = offset + 1; n <= end;) {
      const base = first(n, 128);
      const last = Math.min(end, base + 127);
      const ref = pages[base];
      if (ref) {
        const page = await fetchObject<Record<number, unknown>>(this.objects, this.root, ref);
        for (let i = n; i <= last; i++) if (page[i] !== undefined) rows.push(page[i]);
      }
      n = last + 1;
    }
    return { rows, nextOffset: end < count ? end : undefined };
  }

  async links(header: number) {
    const key = this.body.links[header];
    if (key) return fetchObject<Links>(this.objects, this.root, key);
  }
}
