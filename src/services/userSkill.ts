import { isSkillRegistryId } from '@lobechat/const';
import type { UserSkillVersionDetail } from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

export type UserSkillDetail = NonNullable<
  Awaited<ReturnType<typeof lambdaClient.userSkill.get.query>>
>;
export type UserSkillVersion = UserSkillDetail['versions'][number];

/**
 * A goal batch's plan skill as its review surfaces read it: its current files
 * and the number of every version it kept, from the skill library.
 */
export interface PlanSkillDetail {
  files: { content: string; path: string }[];
  versions: { note?: string | null; version: number }[];
}

class UserSkillService {
  get = async (id: string) => lambdaClient.userSkill.get.query({ id });

  /**
   * A plan skill with every version it kept. A plan from before plans moved
   * into the skill library is not read: it answers as gone.
   */
  getPlanSkill = async (id: string): Promise<PlanSkillDetail | null> =>
    isSkillRegistryId(id) ? lambdaClient.agentSkills.getLibraryHistory.query({ id }) : null;

  /** One version of a plan skill; `null` for a plan from before the skill library. */
  getVersion = async (id: string, version: number): Promise<UserSkillVersionDetail | null> =>
    isSkillRegistryId(id)
      ? lambdaClient.agentSkills.getLibraryVersion.query({ id, version })
      : null;
}

export const userSkillService = new UserSkillService();
