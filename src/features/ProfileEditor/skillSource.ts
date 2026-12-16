import type { SkillListItem } from '@lobechat/types';

import { githubSkillUrl } from '@/features/Marketplace/Skills/github/githubInstalled';

export type SkillSourceKind = 'builtin' | 'community' | 'custom' | 'github';

type UserSkillCandidate = Pick<SkillListItem, 'identifier' | 'manifest' | 'source' | 'upstream'>;

export const resolveUserSkillSource = (skill: UserSkillCandidate): 'custom' | 'github' =>
  githubSkillUrl(skill) ? 'github' : 'custom';

export const buildSkillSourceMap = ({
  builtinSkills,
  marketSkills,
  userSkills,
}: {
  builtinSkills: ReadonlyArray<{ identifier: string }>;
  marketSkills: ReadonlyArray<{ identifier: string }>;
  userSkills: ReadonlyArray<UserSkillCandidate>;
}): Map<string, SkillSourceKind> => {
  const map = new Map<string, SkillSourceKind>();
  for (const skill of builtinSkills) map.set(skill.identifier, 'builtin');
  for (const skill of marketSkills) map.set(skill.identifier, 'community');
  for (const skill of userSkills) map.set(skill.identifier, resolveUserSkillSource(skill));
  return map;
};
