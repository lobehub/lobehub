import { and, eq, lte, notExists } from 'drizzle-orm';

import { agentSkillBindings, agentSkillVersions } from '../schemas';
import type { Transaction } from '../type';

/** The newest published versions a skill keeps; publishing another drops the oldest. */
export const MAX_SKILL_VERSIONS = 100;

/**
 * Drops the versions of a skill older than its newest {@link MAX_SKILL_VERSIONS}.
 * Call it in the transaction that published `latestVersion`. A version an agent
 * pins is kept however old it is: that agent still runs it.
 *
 * Returns:
 * - The package hashes the dropped versions held. Another version, skill or user
 *   may share them: pass them to `SkillZipRepository.releaseUnused` once the
 *   transaction has committed.
 */
export const pruneSkillVersions = async (
  tx: Transaction,
  skillId: string,
  latestVersion: number,
): Promise<string[]> => {
  const newestExpired = latestVersion - MAX_SKILL_VERSIONS;
  if (newestExpired < 1) return [];

  const dropped = await tx
    .delete(agentSkillVersions)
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
      ),
    )
    .returning({ zipFileHash: agentSkillVersions.zipFileHash });
  return dropped.flatMap((row) => row.zipFileHash ?? []);
};
