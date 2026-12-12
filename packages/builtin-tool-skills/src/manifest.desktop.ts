import type { BuiltinToolManifest } from '@lobechat/types';

import {
  activateSkillApi,
  execScriptBaseParams,
  manifestMeta,
  readReferenceApi,
  skillAuthoringApis,
} from './manifest.base';
import { systemPrompt } from './systemRole.desktop';
import { SkillsApiName, SkillsIdentifier } from './types';

export const SkillsManifest: BuiltinToolManifest = {
  api: [
    activateSkillApi,
    readReferenceApi,
    {
      description:
        'Execute a command that needs resources bundled with the activated skill (its scripts, packages or config files). Commands run directly on the local system. The system automatically uses the current skill context from the most recent activateSkill call. Run other commands, including generic CLI commands a skill mentions, with the Local System runCommand. Returns the command output.',
      humanIntervention: 'required',
      name: SkillsApiName.execScript,
      parameters: {
        properties: execScriptBaseParams,
        required: ['description', 'command'],
        type: 'object',
      },
    },
    ...skillAuthoringApis,
  ],
  identifier: SkillsIdentifier,
  meta: manifestMeta,
  systemRole: systemPrompt,
  type: 'builtin',
};
