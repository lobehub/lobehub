import type { LobeChatDatabase } from '@lobechat/database';

import { backfillAgentDocumentSkills } from './agentDocumentSkills';
import type { BackfillOptions, BackfillStats } from './shared';
import { backfillUserSkills } from './userSkills';

export type { BackfillOptions, BackfillStats } from './shared';
export { backfillAgentDocumentSkills, backfillUserSkills };

export const SKILL_BACKFILL_STORES = ['agent-documents', 'user-skills'] as const;
export type SkillBackfillStore = (typeof SKILL_BACKFILL_STORES)[number];

/**
 * Moves both legacy skill stores in `documents` into the skill registry:
 * Agent Signal's agent-document skills become their agent's own skills, the
 * user skill library becomes private library skills. Dry run unless
 * `execute`; idempotent and resumable (see each store's backfill).
 */
export const backfillSkillRegistry = async (
  db: LobeChatDatabase,
  options: BackfillOptions & { stores?: readonly SkillBackfillStore[] },
): Promise<Partial<Record<SkillBackfillStore, BackfillStats>>> => {
  const stores = options.stores ?? SKILL_BACKFILL_STORES;
  const result: Partial<Record<SkillBackfillStore, BackfillStats>> = {};
  if (stores.includes('agent-documents'))
    result['agent-documents'] = await backfillAgentDocumentSkills(db, options);
  if (stores.includes('user-skills')) result['user-skills'] = await backfillUserSkills(db, options);
  return result;
};
