import type { LobeChatDatabase } from '@lobechat/database';
import { agentSkillVersions } from '@lobechat/database/schemas';
import { and, eq, sql } from 'drizzle-orm';
import matter from 'gray-matter';

import { safeMatterOptions } from '@/server/utils/safeMatterOptions';

/** Options every store's backfill takes. */
export interface BackfillOptions {
  /** Bundles read per query. */
  batchSize: number;
  /** Write; without it the run only reports what it would do. */
  execute: boolean;
  /** Stop once this many skills were moved (or would be, in a dry run). */
  limit?: number;
  /** One JSON-serialisable line per event and per batch. */
  log?: (line: Record<string, unknown>) => void;
}

export interface BackfillStats {
  /** Already in the registry from an earlier run. */
  alreadyMigrated: number;
  failed: number;
  /** Moved into the registry (in a dry run: would be). */
  migrated: number;
  /** Legacy bundles read. */
  scanned: number;
  /** Left alone, by reason. */
  skipped: Record<string, number>;
}

export const emptyStats = (): BackfillStats => ({
  alreadyMigrated: 0,
  failed: 0,
  migrated: 0,
  scanned: 0,
  skipped: {},
});

export const countSkip = (stats: BackfillStats, reason: string) => {
  stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
};

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * `SKILL.md` split into its frontmatter and body. A block that does not parse
 * leaves the whole text as the body, as a run reads it today.
 */
export const splitSkillMd = (raw: string): { body: string; data: Record<string, unknown> } => {
  try {
    const parsed = matter(raw, safeMatterOptions);
    const data =
      parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
        ? (parsed.data as Record<string, unknown>)
        : {};
    return { body: parsed.content.trim(), data };
  } catch {
    return { body: raw.trim(), data: {} };
  }
};

/** A frontmatter description is one line; legacy rows may hold several. */
export const toSingleLine = (value: unknown): string =>
  typeof value === 'string' ? value.replaceAll(/\s+/g, ' ').trim() : '';

/** Whether a version of this registry skill was moved from the legacy document. */
export const isMigratedFrom = async (
  db: LobeChatDatabase,
  skillId: string,
  sourceDocumentId: string,
): Promise<boolean> => {
  const [row] = await db
    .select({ id: agentSkillVersions.id })
    .from(agentSkillVersions)
    .where(
      and(
        eq(agentSkillVersions.skillId, skillId),
        sql`${agentSkillVersions.origin} ->> 'kind' = 'migration'`,
        sql`${agentSkillVersions.origin} ->> 'sourceDocumentId' = ${sourceDocumentId}`,
      ),
    )
    .limit(1);
  return !!row;
};

/** A unique-index violation, as postgres and drizzle's wrapped errors report it. */
export const isUniqueViolation = (error: unknown) =>
  (error as { code?: string })?.code === '23505' ||
  (error as { cause?: { code?: string } })?.cause?.code === '23505';
