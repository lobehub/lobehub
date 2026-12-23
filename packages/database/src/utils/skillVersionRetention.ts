import type { SkillResourceMeta } from '@lobechat/types';
import { and, asc, eq, gt, gte, inArray, lte, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { agentSkillBindings, agentSkillVersions, globalFiles } from '../schemas';
import type { Transaction } from '../type';

/** The newest published versions a skill keeps; publishing another drops the oldest. */
export const MAX_SKILL_VERSIONS = 100;

/** A package stored after this is reserved: the version that brings it may not be written yet. */
export const skillZipReservedSince = () => sql`now() - interval '10 minutes'`;

/**
 * Versions one publish drops at most. Releasing their packages and file copies
 * from storage is part of the publish, so a skill far over the limit comes back
 * to it over several publishes instead of stalling one of them.
 */
export const MAX_DROPPED_VERSIONS_PER_PUBLISH = 20;

/** What a dropped version held in storage. */
export interface DroppedSkillVersion {
  resources: Record<string, SkillResourceMeta> | null;
  zipFileHash: string | null;
}

/**
 * Drops the oldest versions of a skill past its newest {@link MAX_SKILL_VERSIONS}.
 * Call it in the transaction that published `latestVersion`. A version an agent
 * pins is kept however old it is: that agent still runs it.
 *
 * So is, for now, the last version holding a package still reserved. The
 * package cannot be released yet, and only the version names it: a later
 * publish drops both.
 *
 * Returns:
 * - What the dropped versions held. Another version, skill or user may share it:
 *   release it with `SkillStorageRepository` once the transaction has committed.
 */
export const pruneSkillVersions = async (
  tx: Transaction,
  skillId: string,
  latestVersion: number,
): Promise<DroppedSkillVersion[]> => {
  const newestExpired = latestVersion - MAX_SKILL_VERSIONS;
  if (newestExpired < 1) return [];

  const newer = alias(agentSkillVersions, 'newer_skill_versions');
  const expired = tx
    .select({ id: agentSkillVersions.id })
    .from(agentSkillVersions)
    .where(
      and(
        eq(agentSkillVersions.skillId, skillId),
        lte(agentSkillVersions.version, newestExpired),
        notExists(
          tx
            .select({ id: agentSkillBindings.id })
            .from(agentSkillBindings)
            .where(
              and(
                eq(agentSkillBindings.skillId, agentSkillVersions.skillId),
                eq(agentSkillBindings.pinnedVersion, agentSkillVersions.version),
              ),
            ),
        ),
        notExists(
          tx
            .select({ hash: globalFiles.hashId })
            .from(globalFiles)
            .where(
              and(
                eq(globalFiles.hashId, agentSkillVersions.zipFileHash),
                gte(globalFiles.accessedAt, skillZipReservedSince()),
                notExists(
                  tx
                    .select({ id: newer.id })
                    .from(newer)
                    .where(
                      and(
                        eq(newer.skillId, agentSkillVersions.skillId),
                        eq(newer.zipFileHash, agentSkillVersions.zipFileHash),
                        gt(newer.version, agentSkillVersions.version),
                      ),
                    ),
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(agentSkillVersions.version))
    .limit(MAX_DROPPED_VERSIONS_PER_PUBLISH);

  return tx.delete(agentSkillVersions).where(inArray(agentSkillVersions.id, expired)).returning({
    resources: agentSkillVersions.resources,
    zipFileHash: agentSkillVersions.zipFileHash,
  });
};
