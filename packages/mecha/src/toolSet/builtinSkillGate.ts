import {
  AgentBrowserIdentifier,
  ArtifactsIdentifier,
  builtinSkillManifests,
  LobeHubIdentifier,
  VentGuideIdentifier,
} from '@lobechat/builtin-skills/manifests';
import { type LobeAgentChatConfig, resolveToolMode } from '@lobechat/types';

/** The bundled skills an account could uninstall before the choice moved to each agent. */
export const legacyBuiltinSkillIds: readonly string[] = [
  AgentBrowserIdentifier,
  ArtifactsIdentifier,
  LobeHubIdentifier,
];

/** Only the bundled skills that used to have a library uninstall action need this fallback. */
export const getLegacyDisabledBuiltinSkillIds = (
  uninstalled: readonly string[],
  overrides: readonly string[],
): string[] =>
  uninstalled.filter((id) => legacyBuiltinSkillIds.includes(id) && !overrides.includes(id));

const defaultBuiltinSkillIds: readonly string[] = builtinSkillManifests.map(
  ({ identifier }) => identifier,
);
const noImplicitSkills: readonly string[] = [];

/**
 * Builtin skills every run may load without the agent opting in. They are part
 * of the runtime contract, not an optional capability: the lobe-agent vent
 * prompt tells the model to load the vent guidance before venting, so it has to
 * resolve even when the agent never enabled it.
 */
export const alwaysAvailableBuiltinSkillIds: readonly string[] = [VentGuideIdentifier];

export type SkillDiscoveryChatConfig = Pick<
  LobeAgentChatConfig,
  'enableAgentMode' | 'skillActivateMode' | 'toolMode'
>;

/**
 * Every bundled skill is on for every agent, with no entry in its plugins, until
 * that agent turns it off. A manual-mode agent has to select its skills, and a
 * `custom` toolset is exactly what the agent declares.
 */
export const getDefaultBuiltinSkillIds = (
  chatConfig: SkillDiscoveryChatConfig | null | undefined,
): readonly string[] =>
  chatConfig?.skillActivateMode !== 'manual' && resolveToolMode(chatConfig) === 'agent'
    ? defaultBuiltinSkillIds
    : noImplicitSkills;

/**
 * @deprecated The agent's age no longer matters: use {@link getDefaultBuiltinSkillIds}.
 * Kept until LobeHub Cloud stops importing it.
 */
export const getImplicitBuiltinSkillIds = (
  _createdAt: Date | string | undefined,
  chatConfig: SkillDiscoveryChatConfig | null | undefined,
): readonly string[] => getDefaultBuiltinSkillIds(chatConfig);

/** Builtin skills that only work where the run can execute commands on a device. */
const DEVICE_ONLY_BUILTIN_SKILLS = new Set<string>([AgentBrowserIdentifier]);

export interface BuiltinSkillEnvironment {
  /**
   * The run can execute commands on a device: the desktop app is itself that
   * device, a gateway run needs a device-capable execution plan. The
   * compile-time `isDesktop` constant is meaningless on the server.
   */
  canExecuteOnDevice: boolean;
}

/**
 * Whether a builtin skill may be listed and activated for this run.
 *
 * Kept in its own module, free of every other tool import, so the leaf callers
 * that only need this gate (store slices, settings UI) do not pull the whole
 * runtime graph in behind it.
 */
export const isBuiltinSkillEnabled = (
  skillId: string,
  environment: BuiltinSkillEnvironment,
): boolean => {
  if (DEVICE_ONLY_BUILTIN_SKILLS.has(skillId)) return environment.canExecuteOnDevice;
  return true;
};
