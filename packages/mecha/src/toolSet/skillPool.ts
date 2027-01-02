import { type OperationSkillSet, SkillEngine, type SkillMeta } from '@lobechat/context-engine';
import debug from 'debug';

import {
  alwaysAvailableBuiltinSkillIds,
  type BuiltinSkillEnvironment,
  isBuiltinSkillEnabled,
} from './builtinSkillGate';

const log = debug('mecha:skillPool');

export type { BuiltinSkillEnvironment };
export { isBuiltinSkillEnabled } from './builtinSkillGate';

/**
 * The skill sources of a run, in precedence order. A host that has no such
 * source leaves it out: the browser runtime scans no project directory and
 * mounts no agent-document bundles.
 */
export interface SkillPoolSources {
  /** Agent-document skill bundles, identified as `agent-skills:<filename>`. */
  agentSkills?: readonly SkillMeta[];
  builtin?: readonly SkillMeta[];
  /** The user's DB skills (personal and market installs). */
  db?: readonly SkillMeta[];
  /** SKILL.md files scanned from the run's project or device directory. */
  project?: readonly SkillMeta[];
}

export interface AssembleSkillPoolOptions {
  /** Builtin and library skills explicitly enabled for on-demand loading. */
  autoSkillIds?: readonly string[];
  /** Gates the device-only builtin skills. */
  canExecuteOnDevice?: boolean;
  /** Skills the agent explicitly disabled; neither listed nor activatable. */
  disabledIds?: readonly string[];
  /**
   * The run's enabled plugin ids, paired with the pool for the resolver: a
   * skill matching one is auto-activated and its content injected directly.
   */
  enabledPluginIds?: readonly string[];
  /** Builtins on by default for this run, without an entry in the agent's plugins. */
  implicitBuiltinSkillIds?: readonly string[];
  /**
   * Identifiers a share configuration allows. `undefined` means the run is not
   * shared; an empty list collapses the pool to nothing.
   */
  shareAllowedIds?: readonly string[];
  /**
   * The agent's skill activation mode. `manual` means what the UI promises —
   * "only user-selected tools and skills are available to AI" — so the
   * selectable sources collapse to `enabledPluginIds`. Withholding the
   * discovery tools is not enough on its own: `activateSkill` ships with the
   * always-on `builtin-skills` tool, which offers it whenever this pool is not
   * empty, and resolves against this pool.
   */
  skillActivateMode?: 'auto' | 'manual';
  /**
   * Skills this turn needs to stay selectable even in `manual` mode (e.g. the
   * lobehub skill for a `<refer_topic>` turn). They are not pinned, so their
   * content is only loaded through `activateSkill`.
   */
  turnSkillIds?: readonly string[];
}

/**
 * The candidate pool `<available_skills>` is built from and `activateSkill`
 * resolves against. Precedence on a name collision is
 * project > db > agent-skills > builtin, disabled skills and anything a share
 * configuration withholds are dropped here rather than rule-gated later — the
 * resolver annotates its input rather than shrinking it, so a skill left in
 * the pool stays activatable.
 */
export const assembleSkillPool = (
  sources: SkillPoolSources,
  options: AssembleSkillPoolOptions = {},
): OperationSkillSet => {
  const enabledPluginIds = new Set(options.enabledPluginIds ?? []);
  const turnSkillIds = new Set(options.turnSkillIds ?? []);
  // Library skills are opt-in per agent. A legacy pin and explicit auto both
  // make a skill discoverable, even on agents with the old manual setting.
  const on = new Set([...enabledPluginIds, ...turnSkillIds, ...(options.autoSkillIds ?? [])]);
  const offered = (skills: readonly SkillMeta[] = []) =>
    skills.filter((skill) => on.has(skill.identifier));

  // Manual mode exposes only what the user (or turn) opted into. Project / device
  // skills come from the working directory and stay visible either way.
  const selectable =
    options.skillActivateMode === 'manual'
      ? offered
      : (skills: readonly SkillMeta[] = []) => skills;

  const ordered = [
    ...(sources.project ?? []),
    ...offered(sources.db),
    ...selectable(sources.agentSkills),
    ...(sources.builtin ?? []).filter(
      (skill) =>
        on.has(skill.identifier) ||
        options.implicitBuiltinSkillIds?.includes(skill.identifier) ||
        alwaysAvailableBuiltinSkillIds.includes(skill.identifier),
    ),
  ];
  const disabled = new Set(options.disabledIds ?? []);
  const shareAllowed = options.shareAllowedIds ? new Set(options.shareAllowedIds) : undefined;
  const seenNames = new Set<string>();

  const skills = ordered.filter((skill) => {
    if (disabled.has(skill.identifier)) return false;
    if (shareAllowed && !shareAllowed.has(skill.identifier)) return false;
    // Agent-document skills carry their prefix in `name`, so they can only
    // collide with each other; dedupe by name keeps one shape for the engine.
    if (seenNames.has(skill.name)) return false;
    seenNames.add(skill.name);
    return true;
  });

  log(
    'Assembled %d/%d skills (project=%d db=%d agent=%d builtin=%d)',
    skills.length,
    ordered.length,
    sources.project?.length ?? 0,
    sources.db?.length ?? 0,
    sources.agentSkills?.length ?? 0,
    sources.builtin?.length ?? 0,
  );

  const engine = new SkillEngine({
    enableChecker: (skill) =>
      isBuiltinSkillEnabled(skill.identifier, {
        canExecuteOnDevice: options.canExecuteOnDevice ?? false,
      }),
    skills,
  });
  return engine.generate([...enabledPluginIds]);
};
