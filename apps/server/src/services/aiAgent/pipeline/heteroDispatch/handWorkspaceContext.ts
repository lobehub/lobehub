import type { ProjectSkillMeta, WorkingDirEntry, WorkspaceInitResult } from '@lobechat/types';
import { FILESYSTEM_SKILL_SELECTION_PREFIX, getWorkingDirEffectivePath } from '@lobechat/types';
import debug from 'debug';

import type { DeviceModel } from '@/database/models/device';
import { deviceGateway } from '@/server/services/deviceGateway';
import { redisService } from '@/server/services/redis';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import {
  isSelectedSkillMissing,
  isWorkspaceCacheFresh,
  upsertWorkspaceScan,
} from '../../workspaceInitCache';

const log = debug('lobe-server:ai-agent-service');

/**
 * Cap on an inline Brain-Hand `initWorkspace` RPC so an unreachable or legacy
 * Hand device never stalls Brain dispatch for the full 30 s gateway default.
 */
export const HAND_WORKSPACE_INIT_TIMEOUT_MS = 10_000;

/** Total character budget for project instruction files, spent nearest first. */
export const HAND_WORKSPACE_MAX_INSTRUCTION_CHARS = 32_000;

/** Character budget for the `<available_skills>` section (matches `@lobechat/prompts`). */
export const HAND_WORKSPACE_MAX_SKILLS_CHARS = 48_000;

const COMPACT_SKILLS_HEADER_RESERVE = 1200;
const MIN_COMPACT_DESCRIPTION_CHARS = 24;

export type HandWorkspaceMode = 'device-exec' | 'hand-proxy';

export interface ResolveHandWorkspaceInitParams {
  /** Source entry path used as the `workingDirs` cache key (preserves worktree metadata). */
  cacheKeyPath?: string;
  device?: {
    deviceId: string;
    workingDirs?: WorkingDirEntry[] | null;
    workspaceId?: string | null;
  };
  deviceId: string;
  deviceModel: Pick<
    DeviceModel,
    'mutatePersonalDeviceWorkingDirs' | 'mutateWorkspaceDeviceWorkingDirs'
  >;
  deviceWorkspaceId?: string;
  /** Bound effective working directory on the Hand device (worktree path when active). */
  effectiveCwd?: string;
  /** True when the Hand device is a managed cloud device still waking up. */
  isWaking: boolean;
  /** Non-empty on resumed turns; avoids live RPCs when only the fallback needs context. */
  resumeSessionId?: string;
  /** Skills explicitly selected by the user for this turn. */
  selectedSkillIds?: readonly string[];
  userId: string;
}

/**
 * Resolve the Hand device's workspace init scan (device global skills + bound
 * project skills + `AGENTS.md`/`CLAUDE.md`) for a Brain-Hand run.
 *
 * Reuses the same `devices.workingDirs[].workspace` cache and TTL as native
 * runs (`operationPrep.resolveWorkspaceInit`):
 * - Fresh cache hit: 0 ms (no RPC).
 * - Stale cache hit: served immediately and refreshed in the background.
 * - Cold miss (or no bound directory): calls `deviceGateway.initWorkspace` once
 *   with a bounded timeout; without a bound directory only device-level skills
 *   (`~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`) are returned
 *   and nothing is written to `workingDirs`.
 * - Waking Hand or resumed turn without missing selected skills: serves cached
 *   data only and never blocks on a live RPC.
 *
 * Best-effort: never throws — failures degrade cleanly to cached data or
 * `undefined` so Brain dispatch still succeeds.
 */
export const resolveHandWorkspaceInit = async (
  params: ResolveHandWorkspaceInitParams,
): Promise<WorkspaceInitResult | undefined> => {
  const {
    cacheKeyPath,
    device,
    deviceId,
    deviceModel,
    deviceWorkspaceId,
    effectiveCwd,
    isWaking,
    resumeSessionId,
    selectedSkillIds,
    userId,
  } = params;

  const workingDirs = device?.workingDirs ?? [];
  const cached = effectiveCwd
    ? workingDirs.find(
        (dir) => dir.path === effectiveCwd || getWorkingDirEffectivePath(dir) === effectiveCwd,
      )
    : undefined;

  try {
    if (isWaking) return cached?.workspace;

    const mustScan =
      !!cached?.workspace && isSelectedSkillMissing(cached.workspace, selectedSkillIds);
    const hasSelectedFilesystemSkill = Boolean(
      selectedSkillIds?.some(
        (id) =>
          id.startsWith(FILESYSTEM_SKILL_SELECTION_PREFIX) ||
          id.startsWith('device:') ||
          id.startsWith('project:'),
      ),
    );
    const allowLiveScan =
      !resumeSessionId || mustScan || (!cached?.workspace && hasSelectedFilesystemSkill);

    if (!effectiveCwd) {
      if (!allowLiveScan) return undefined;
      return await deviceGateway.initWorkspace({
        deviceId,
        timeout: HAND_WORKSPACE_INIT_TIMEOUT_MS,
        userId,
        workspaceId: deviceWorkspaceId,
      });
    }

    if (!mustScan && isWorkspaceCacheFresh(cached, Date.now()) && cached?.workspace) {
      log('execAgent: brain-hand reusing cached workspace init for %s', effectiveCwd);
      return cached.workspace;
    }

    if (!allowLiveScan) return cached?.workspace;

    const scanAndPersist = async (): Promise<WorkspaceInitResult | undefined> => {
      const scannedAt = Date.now();
      const scanned = await deviceGateway.initWorkspace({
        deviceId,
        scope: effectiveCwd,
        timeout: HAND_WORKSPACE_INIT_TIMEOUT_MS,
        userId,
        workspaceId: deviceWorkspaceId,
      });
      if (!scanned) return undefined;

      if (device) {
        const targetPath = cached?.path ?? cacheKeyPath ?? effectiveCwd;
        const mutate = (current: WorkingDirEntry[]) => {
          // Never resurrect an allowlist root removed mid-scan.
          if (cached && !current.some((dir) => dir.path === cached.path)) return current;
          return upsertWorkspaceScan(current, targetPath, scanned, scannedAt);
        };
        try {
          if (device.workspaceId ?? deviceWorkspaceId) {
            await deviceModel.mutateWorkspaceDeviceWorkingDirs(deviceId, mutate);
          } else {
            await deviceModel.mutatePersonalDeviceWorkingDirs(deviceId, mutate);
          }
        } catch (error) {
          log('execAgent: brain-hand workspace cache writeback failed (non-fatal): %O', error);
        }
      }

      log('execAgent: brain-hand scanned workspace init for %s', effectiveCwd);
      return scanned;
    };

    if (!mustScan && cached?.workspace) {
      log(
        'execAgent: brain-hand serving stale workspace init for %s, refreshing in background',
        effectiveCwd,
      );
      afterUnscoped(async () => {
        try {
          if (
            !(await redisService.workspaceRescan.claim({
              cwd: effectiveCwd,
              deviceId,
              userId,
              workspaceId: deviceWorkspaceId,
            }))
          ) {
            return;
          }
          await scanAndPersist();
        } catch (error) {
          log('execAgent: brain-hand background workspace rescan failed: %O', error);
        }
      });
      return cached.workspace;
    }

    const scanned = await scanAndPersist();
    return scanned ?? cached?.workspace;
  } catch (error) {
    log('execAgent: resolveHandWorkspaceInit failed (non-fatal): %O', error);
    return cached?.workspace;
  }
};

const escapeXmlAttr = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const escapeXmlText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const skillSourceOf = (skill: ProjectSkillMeta): 'device' | 'project' =>
  skill.scope === 'device' ? 'device' : 'project';

const isSkillSelected = (skill: ProjectSkillMeta, selected: ReadonlySet<string>): boolean => {
  if (selected.size === 0) return false;
  const source = skillSourceOf(skill);
  return (
    selected.has(`${source}:${skill.name}`) ||
    selected.has(FILESYSTEM_SKILL_SELECTION_PREFIX + skill.name)
  );
};

const shorten = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text;

const fitDescriptionLength = (lengths: number[], room: number): number => {
  let low = 0;
  let high = Math.max(0, ...lengths);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const used = lengths.reduce((sum, length) => sum + Math.min(length, mid), 0);
    if (used <= room) low = mid;
    else high = mid - 1;
  }
  return low;
};

const renderSkillTag = (skill: {
  description: string;
  name: string;
  path: string;
  source: 'device' | 'project';
}) => {
  const attrs = [
    `name="${escapeXmlAttr(skill.name)}"`,
    `source="${skill.source}"`,
    `path="${escapeXmlAttr(skill.path)}"`,
  ];
  return `  <skill ${attrs.join(' ')}>${escapeXmlText(skill.description)}</skill>`;
};

const skillUsageGuidance = (mode: HandWorkspaceMode): string =>
  mode === 'device-exec'
    ? "These skills live on the user's connected device (not in your local scratch directory): `source=\"project\"` comes from the bound project repository, and `source=\"device\"` comes from the user's global skill directories (`~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`). When the user's request matches a skill's description or names it, read its `SKILL.md` on the user's device with `lh device read <path>` (or `lh device exec -- cat <path>` if outside served roots) before acting, follow its instructions, resolve any relative paths (`scripts/`, `references/`, etc.) against the parent directory of `SKILL.md`, and run any commands or scripts on the user's device with `lh device exec -- ...`."
    : 'These skills live on the user\'s connected device: `source="project"` comes from the bound project repository, and `source="device"` comes from the user\'s global skill directories (`~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`). When the user\'s request matches a skill\'s description or names it, read its `SKILL.md` with `read_file` on its `path` before acting, follow its instructions, resolve any relative paths (`scripts/`, `references/`, etc.) against the parent directory of `SKILL.md`, and run any commands or scripts with `run_command`.';

const formatSkillsBlock = (
  skills: ProjectSkillMeta[],
  options: {
    maxSkillsChars: number;
    mode: HandWorkspaceMode;
    selectedSkillIds?: readonly string[];
  },
): string | undefined => {
  const selected = new Set(options.selectedSkillIds ?? []);
  const items = skills.flatMap((skill) => {
    const description = skill.description?.replaceAll(/\s+/g, ' ').trim() ?? '';
    const explicitlySelected = isSkillSelected(skill, selected);
    if (!explicitlySelected && (skill.disableModelInvocation || !description)) return [];
    return [
      {
        description,
        name: skill.name,
        path: skill.path,
        source: skillSourceOf(skill),
      },
    ];
  });
  if (items.length === 0) return undefined;

  const guidance = skillUsageGuidance(options.mode);
  const fullTags = items.map(renderSkillTag).join('\n');
  const full = `${guidance}\n\n<available_skills>\n${fullTags}\n</available_skills>`;
  if (full.length <= options.maxSkillsChars) return full;

  const room = Math.max(0, options.maxSkillsChars - COMPACT_SKILLS_HEADER_RESERVE);
  const bareLengths = items.map((item) => renderSkillTag({ ...item, description: '' }).length + 1);
  const descriptionRoom = room - bareLengths.reduce((sum, len) => sum + len, 0);
  const maxDesc = fitDescriptionLength(
    items.map((item) => item.description.length),
    descriptionRoom,
  );

  let tags: string;
  let omitted = 0;
  if (descriptionRoom > 0 && maxDesc >= MIN_COMPACT_DESCRIPTION_CHARS) {
    tags = items
      .map((item) => renderSkillTag({ ...item, description: shorten(item.description, maxDesc) }))
      .join('\n');
  } else {
    const listed: string[] = [];
    let used = 0;
    for (const [index, item] of items.entries()) {
      if (used + bareLengths[index] > room) break;
      used += bareLengths[index];
      listed.push(renderSkillTag({ ...item, description: '' }));
    }
    omitted = items.length - listed.length;
    tags = listed.join('\n');
  }

  const notes = [
    `There are ${items.length} skills on the device, so descriptions below are shortened; read a skill's SKILL.md for its full instructions.`,
    ...(omitted > 0 ? [`${omitted} more skills are not listed.`] : []),
  ];

  return `${guidance}\n${notes.join('\n')}\n\n<available_skills>\n${tags}\n</available_skills>`;
};

const formatInstructionsBlock = (
  instructions: WorkspaceInitResult['instructions'],
  options: { maxInstructionChars: number; mode: HandWorkspaceMode },
): string | undefined => {
  if (instructions.length === 0) return undefined;

  // Files arrive root first; spend the budget nearest first so a long parent
  // file never crowds out the working directory's own rules.
  let remaining = options.maxInstructionChars;
  const shownLengths = instructions
    .map((item) => item.content.length)
    .reverse()
    .map((length) => {
      const take = Math.min(length, remaining);
      remaining -= take;
      return take;
    })
    .reverse();

  const readHint = (filePath: string | undefined, source: string) => {
    const target = filePath ?? source;
    return options.mode === 'device-exec'
      ? `Read ${target} on the user's device with \`lh device read ${target}\` for the rest.`
      : `Read ${target} with \`read_file\` for the rest.`;
  };

  const blocks = instructions.flatMap((item, index) => {
    const take = shownLengths[index];
    if (take <= 0 && item.content.length > 0) return [];
    const text = item.content.slice(0, take);
    const note =
      text.length === item.content.length
        ? ''
        : `\n[Truncated. ${readHint(item.path, item.source)}]`;
    const pathAttr = item.path ? ` path="${escapeXmlAttr(item.path)}"` : '';
    return [
      `<project_instructions source="${escapeXmlAttr(item.source)}"${pathAttr}>\n${text}${note}\n</project_instructions>`,
    ];
  });

  if (blocks.length === 0) return undefined;
  return blocks.join('\n\n');
};

/**
 * Format a Hand device's `WorkspaceInitResult` into a single bounded XML block
 * for a Brain-Hand run's first-turn (or resume-fallback) `systemContext`.
 *
 * Returns `undefined` when neither instructions nor usable skills are present.
 */
export const formatHandWorkspaceContext = (
  workspace: WorkspaceInitResult | undefined,
  options: {
    deviceName?: string;
    maxInstructionChars?: number;
    maxSkillsChars?: number;
    mode: HandWorkspaceMode;
    selectedSkillIds?: readonly string[];
  },
): string | undefined => {
  if (!workspace) return undefined;

  const instructionsBlock = formatInstructionsBlock(workspace.instructions ?? [], {
    maxInstructionChars: options.maxInstructionChars ?? HAND_WORKSPACE_MAX_INSTRUCTION_CHARS,
    mode: options.mode,
  });
  const skillsBlock = formatSkillsBlock(workspace.skills ?? [], {
    maxSkillsChars: options.maxSkillsChars ?? HAND_WORKSPACE_MAX_SKILLS_CHARS,
    mode: options.mode,
    selectedSkillIds: options.selectedSkillIds,
  });

  if (!instructionsBlock && !skillsBlock) return undefined;

  const sections: string[] = [];
  if (instructionsBlock) {
    sections.push(
      "Agent instruction files on the user's connected device. Follow them for work on the device; the more specific file wins where they disagree.",
      instructionsBlock,
    );
  }
  if (skillsBlock) sections.push(skillsBlock);

  const deviceAttr = options.deviceName ? ` device="${escapeXmlAttr(options.deviceName)}"` : '';
  return `<hand_device_workspace${deviceAttr}>\n${sections.join('\n\n')}\n</hand_device_workspace>`;
};

/**
 * Compact per-turn reminder for resumed sessions when the user explicitly
 * selected a local filesystem skill on that turn.
 */
export const formatSelectedHandSkillsContext = (
  workspace: WorkspaceInitResult | undefined,
  options: {
    mode: HandWorkspaceMode;
    selectedSkillIds?: readonly string[];
  },
): string | undefined => {
  if (!workspace?.skills?.length || !options.selectedSkillIds?.length) return undefined;
  const selected = new Set(options.selectedSkillIds);
  const matched = workspace.skills.filter((skill) => isSkillSelected(skill, selected));
  if (matched.length === 0) return undefined;

  const readAction =
    options.mode === 'device-exec'
      ? "read its `SKILL.md` on the user's device with `lh device read <path>`"
      : 'read its `SKILL.md` with `read_file` on its `path`';
  const tags = matched
    .map((skill) =>
      renderSkillTag({
        description: skill.description?.replaceAll(/\s+/g, ' ').trim() ?? '',
        name: skill.name,
        path: skill.path,
        source: skillSourceOf(skill),
      }),
    )
    .join('\n');

  return `<selected_hand_skills>\nThe user explicitly selected the following skill(s) on their connected device for this turn; ${readAction} and follow the instructions.\n${tags}\n</selected_hand_skills>`;
};
