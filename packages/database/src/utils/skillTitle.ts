import { cleanSkillTitle } from '@lobechat/utils/skillTitle';
import { sql } from 'drizzle-orm';

import { agentSkills } from '../schemas';

/** `extractSkillTitle` in SQL, so a list does not carry every skill's text. */
export const skillTitle = sql<
  string | null
>`substring(split_part(${agentSkills.content}, '\`\`\`', 1) from '(?n)^#[ \\t]+([^\\r\\n]+)')`;

export const withCleanTitle = <T extends { title: string | null }>(row: T): T => ({
  ...row,
  title: cleanSkillTitle(row.title) ?? null,
});
