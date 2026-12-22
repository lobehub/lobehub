import { SkillsApiName, SkillsIdentifier } from '@lobechat/builtin-tool-skills';

import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

export const skillDeviceFeature = 'skill.device.v1';
export const isSkillScript = (identifier: string, apiName: string) =>
  identifier === SkillsIdentifier && apiName === SkillsApiName.execScript;

// A skill archive belongs to the requesting principal. A grant for a
// teammate's shell never authorizes copying a private skill to that machine.
export const deviceSkill = (tool: ToolDefinition) =>
  tool.executor === 'device' &&
  isSkillScript(tool.namespace, tool.apiName) &&
  tool.scopes.length === 3 &&
  tool.scopes[0] === 'builtin' &&
  tool.scopes[1] === 'builtin' &&
  tool.scopes[2] === skillDeviceFeature &&
  !tool.deviceOwnerId &&
  !tool.deviceGrantRevision;
