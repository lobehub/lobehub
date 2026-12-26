import type { BuiltinSkill } from '@lobechat/types';

import { systemPrompt } from './content';
import { VentGuideIdentifier, VentGuideManifest } from './manifest';

export { VentGuideIdentifier };

export const VentGuideSkill: BuiltinSkill = {
  ...VentGuideManifest,
  content: systemPrompt,
};
