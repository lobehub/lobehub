import type { BuiltinSkill } from '@lobechat/types';

import { systemPrompt } from './content';
import { SkillCurationIdentifier, SkillCurationManifest } from './manifest';

export { SkillCurationIdentifier };

export const SkillCurationSkill: BuiltinSkill = {
  ...SkillCurationManifest,
  content: systemPrompt,
};
