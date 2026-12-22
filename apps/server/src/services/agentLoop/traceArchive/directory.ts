import { z } from 'zod';

import type { TraceManifest } from './manifest';
import { PoolIntegrityError, type PoolLink, TracePool } from './pool';

const width = 128;
const header = (seq: number) => seq - ((seq - 1) % width);
const sequence = z.number().int().positive();
const linkSchema = z.tuple([
  sequence,
  z.number().int().nonnegative(),
  z.array(sequence),
  z.array(sequence),
]);

// Immutable backlinks are produced while sealing a continuous revision.
export class PoolDirectory {
  private pages = new Map<number, Record<number, PoolLink>>();

  add(seq: number, link: PoolLink) {
    const head = header(seq);
    const page = this.pages.get(head) ?? {};
    page[seq] = link;
    this.pages.set(head, page);
  }

  publish(index: TraceManifest) {
    for (const [n, links] of this.pages) index.addLinks(n, links);
  }
}

export const needsDirectory = (end: number) => end > width;

// Walk only the pages holding the requested lists or their bases. A
// message stored in an obsolete step does not also pull in that step's
// parameters, input history and all of their transitive dependencies.
export async function indexedPool(index: TraceManifest, selected: number[]) {
  if (!needsDirectory(Math.max(...selected))) return;
  const pages = new Map<number, Record<string, unknown>>();
  const lists = new Set<number>();
  const values = new Set<number>();
  const roots = new Set(selected);
  let frontier = [...roots];
  while (frontier.length) {
    const missing = [...new Set(frontier.map(header))].filter((key) => !pages.has(key));
    if (missing.length) {
      for (const head of missing) {
        const links = await index.links(head);
        if (!links) return;
        pages.set(head, links);
      }
    }
    const next = new Set<number>();
    for (const seq of frontier) {
      const raw = pages.get(header(seq))?.[seq];
      if (raw === undefined) return;
      const parsed = linkSchema.safeParse(raw);
      if (!parsed.success) throw new PoolIntegrityError();
      const [start, parent, sources, inputs] = parsed.data;
      if (start > seq || parent >= start) throw new PoolIntegrityError();
      for (const owner of roots.has(seq) ? [...inputs, ...sources] : sources) {
        if (owner >= seq) throw new PoolIntegrityError();
        values.add(owner);
      }
      for (let i = start; i <= seq; i++) lists.add(i);
      if (parent && !lists.has(parent)) next.add(parent);
    }
    frontier = [...next];
  }
  const pool = new TracePool();
  // Preserve the same ordered digest checks as full validation. Check
  // inputs only at roots and ignore unused list edges of value owners.
  const sorted = [...new Set([...values, ...lists])].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 512) {
    const part = sorted.slice(i, i + 512);
    const rows = await index.entries(part);
    if (rows.length !== part.length) throw new PoolIntegrityError();
    for (const row of rows)
      pool.add(
        row.seq,
        row.poolIndex,
        roots.has(row.seq) ? 'all' : lists.has(row.seq) ? 'list' : 'values',
      );
  }
  return pool;
}
