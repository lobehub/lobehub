import { SkillsApiName } from '../../types';
import { ExecScriptInspector } from './ExecScript';
import { ReadReferenceInspector } from './ReadReference';
import { RunCommandInspector } from './RunCommand';
import { RunSkillInspector } from './RunSkill';
import { SkillAuthoringInspectors } from './SkillAuthoring';

export const SkillsInspectors = {
  [SkillsApiName.execScript]: ExecScriptInspector,
  [SkillsApiName.readReference]: ReadReferenceInspector,
  [SkillsApiName.runCommand]: RunCommandInspector,
  [SkillsApiName.activateSkill]: RunSkillInspector,
  ...SkillAuthoringInspectors,
  // @deprecated skill id
  runSkill: RunSkillInspector,
};
