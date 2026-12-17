import { isSkillRegistryId } from '@lobechat/const';
import type { UserSkillVersionDetail } from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

export type UserSkillDetail = NonNullable<
  Awaited<ReturnType<typeof lambdaClient.userSkill.get.query>>
>;
export type UserSkillVersion = UserSkillDetail['versions'][number];

/**
 * A goal batch's plan skill as its review surfaces read it: its current files
 * and the number of every version it kept. Either a skill library skill or, for
 * a batch planned before plans moved there, a documents-backed user skill.
 */
export interface PlanSkillDetail {
  files: { content: string; path: string }[];
  versions: { note?: string | null; version: number }[];
}

class UserSkillService {
  get = async (id: string) => lambdaClient.userSkill.get.query({ id });

  /** A plan skill with every version it kept, from whichever store holds it. */
  getPlanSkill = async (id: string): Promise<PlanSkillDetail | null> =>
    isSkillRegistryId(id)
      ? lambdaClient.agentSkills.getLibraryHistory.query({ id })
      : ((await this.get(id)) ?? null);

  getVersion = async (id: string, version: number): Promise<UserSkillVersionDetail | null> =>
    isSkillRegistryId(id)
      ? lambdaClient.agentSkills.getLibraryVersion.query({ id, version })
      : lambdaClient.userSkill.getVersion.query({ id, version });
}

export const userSkillService = new UserSkillService();
