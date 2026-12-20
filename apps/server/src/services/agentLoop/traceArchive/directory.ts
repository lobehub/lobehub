import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { agentLoopTraceSteps as steps } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { PoolIntegrityError, type PoolLink, TracePool } from './pool';

const width = 128;
const header = (seq: number) => seq - ((seq - 1) % width);
const blank = { version: 1, entries: [], inputs: [] };
const sequence = z.number().int().positive();
const linkSchema = z.tuple([
  sequence,
  z.number().int().nonnegative(),
  z.array(sequence),
  z.array(sequence),
]);

// Build once, in the same transaction as the final contiguous version.
// Existing per-step indexes and objects remain readable by older hosts.
// Short, live and pre-index recordings retain the sequential read path.
export class PoolDirectory {
  private pages = new Map<number, Record<number, PoolLink>>();

  add(seq: number, link: PoolLink) {
    const head = header(seq);
    const page = this.pages.get(head) ?? {};
    page[seq] = link;
    this.pages.set(head, page);
  }

  async publish(db: LobeChatDatabase, operationId: string) {
    const heads = [...this.pages.keys()];
    for (let i = 0; i < heads.length; i += 16) {
      const keys = heads.slice(i, i + 16);
      const data = JSON.stringify(
        Object.fromEntries(keys.map((key) => [key, this.pages.get(key)])),
      );
      await db
        .update(steps)
        .set({
          poolIndex: sql`coalesce(${steps.poolIndex}, ${JSON.stringify(blank)}::jsonb) ||
         jsonb_build_object('links', (${data}::jsonb)->(${steps.seq}::text))`,
        })
        .where(and(eq(steps.operationId, operationId), inArray(steps.seq, keys)));
    }
  }
}

export const needsDirectory = (end: number) => end > width;

// Walk only the pages holding the requested lists or their bases. A
// message stored in an obsolete step does not also pull in that step's
// parameters, input history and all of their transitive dependencies.
export async function indexedPool(db: LobeChatDatabase, operationId: string, selected: number[]) {
  if (!needsDirectory(Math.max(...selected))) return;
  const pages = new Map<number, Record<string, unknown>>();
  const lists = new Set<number>();
  const values = new Set<number>();
  const roots = new Set(selected);
  let frontier = [...roots];
  while (frontier.length) {
    const missing = [...new Set(frontier.map(header))].filter((key) => !pages.has(key));
    if (missing.length) {
      const rows = await db
        .select({
          seq: steps.seq,
          links: sql<Record<string, unknown> | null>`${steps.poolIndex}->'links'`,
        })
        .from(steps)
        .where(and(eq(steps.operationId, operationId), inArray(steps.seq, missing)));
      if (rows.length !== missing.length) return;
      for (const row of rows) {
        if (!row.links) return;
        pages.set(row.seq, row.links);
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
    const rows = await db
      .select({ seq: steps.seq, index: steps.poolIndex })
      .from(steps)
      .where(and(eq(steps.operationId, operationId), inArray(steps.seq, part)))
      .orderBy(asc(steps.seq));
    if (rows.length !== part.length) throw new PoolIntegrityError();
    for (const row of rows)
      pool.add(
        row.seq,
        row.index,
        roots.has(row.seq) ? 'all' : lists.has(row.seq) ? 'list' : 'values',
      );
  }
  return pool;
}
