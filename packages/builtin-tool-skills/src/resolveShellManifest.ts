import {
  deviceFileDelivery,
  extractExecutionEnvironment,
  getShellSystemPrompt,
  skillAuthoringPrompt,
} from './systemRole';
import { SKILL_AUTHORING_API_NAMES, SkillsApiName } from './types';

/**
 * APIs that only do something once a skill is loaded: `activateSkill` and
 * `readReference` resolve against the run's skill pool, and `execScript` runs
 * inside the directory of an activated skill.
 *
 * Listed by what needs a skill rather than by what is the shell, so an API
 * added to this tool later stays offered on a run without skills unless it is
 * added here on purpose.
 */
export const SKILL_BOUND_API_NAMES: ReadonlySet<string> = new Set<string>([
  SkillsApiName.activateSkill,
  SkillsApiName.execScript,
  SkillsApiName.readReference,
]);

/**
 * The part of the Skills tool that works with no skill available: the sandbox
 * shell (`runCommand`), `exportFile`, and the authoring APIs — writing the
 * agent's first skill must not wait for it to have one.
 *
 * Takes the manifest the run already resolved, so whatever the execution
 * environment or scope did to it (description preambles, hidden APIs, the
 * `<execution_environment>` fact) carries over. Returns `undefined` when
 * nothing is left (Agent Share). Remote devices retain file export without
 * the sandbox shell; desktop-local keeps only the authoring APIs.
 */
export const resolveSkillsShellManifest = <
  T extends { api: { name: string }[]; systemRole?: string },
>(
  manifest: T,
): T | undefined => {
  const api = manifest.api.filter(({ name }) => !SKILL_BOUND_API_NAMES.has(name));
  if (api.length === 0) return undefined;

  const authoring = api.some(({ name }) => SKILL_AUTHORING_API_NAMES.has(name));
  const shellApi = api.filter(({ name }) => !SKILL_AUTHORING_API_NAMES.has(name));

  // A device has no sandbox shell. Retain its file hand-off instructions,
  // not the cloud sandbox instructions for the identically named export API.
  if (
    shellApi.length === 1 &&
    shellApi[0].name === SkillsApiName.exportFile &&
    'humanIntervention' in shellApi[0] &&
    shellApi[0].humanIntervention === 'required'
  ) {
    return {
      ...manifest,
      api,
      systemRole: authoring ? `${deviceFileDelivery}\n${skillAuthoringPrompt}` : deviceFileDelivery,
    };
  }
  const offered = new Set(shellApi.map(({ name }) => name));
  const role = getShellSystemPrompt({
    authoring,
    exportFile: offered.has(SkillsApiName.exportFile),
    runCommand: offered.has(SkillsApiName.runCommand),
  });

  return {
    ...manifest,
    api,
    systemRole: `${role}${extractExecutionEnvironment(manifest.systemRole)}`,
  };
};
