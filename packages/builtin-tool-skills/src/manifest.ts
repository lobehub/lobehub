import type { BuiltinToolManifest } from '@lobechat/types';

import {
  activateSkillApi,
  execScriptBaseParams,
  exportFileApi,
  getCommandOutputApi,
  manifestMeta,
  readReferenceApi,
  runCommandApi,
  skillAuthoringApis,
} from './manifest.base';
import { systemPrompt } from './systemRole';
import { SkillsApiName, SkillsIdentifier } from './types';

export const SkillsManifest: BuiltinToolManifest = {
  api: [
    activateSkillApi,
    readReferenceApi,
    runCommandApi,
    getCommandOutputApi,
    {
      description:
        'Execute a command that needs resources bundled with the activated skill (its scripts, packages or config files). The system automatically uses the current skill context from the most recent activateSkill call. Run other commands, including generic CLI commands a skill mentions, with the general shell tool. Returns the command output.',
      humanIntervention: 'required',
      name: SkillsApiName.execScript,
      parameters: {
        properties: execScriptBaseParams,
        required: ['description', 'command'],
        type: 'object',
      },
    },
    exportFileApi,
    ...skillAuthoringApis,
  ],
  identifier: SkillsIdentifier,
  meta: manifestMeta,
  systemRole: systemPrompt,
  type: 'builtin',
};
