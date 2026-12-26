import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  LOCAL_SKILL_AGENTS,
  type LocalSkillAgentId,
  SHARED_SKILLS_DIR,
} from '@lobechat/heterogeneous-agents/localSkillAgents';

import type { LocalSkill } from './local';

/** An agent found on this computer, with the folders it reads, links resolved. */
export interface DetectedAgent {
  /** Other agents' own folders it reads too. */
  followed: { agent: LocalSkillAgentId; folder: string }[];
  id: LocalSkillAgentId;
  name: string;
  own: string;
  shared?: string;
}

export interface AgentAccess {
  id: LocalSkillAgentId;
  /**
   * It cannot be switched off alone: it reads the folder of this agent, or shares
   * one with it.
   */
  lockedBy?: LocalSkillAgentId;
  /** Switching it off moves the folder itself, out of sight of tools `lh` does not know. */
  moves?: boolean;
  on: boolean;
}

/** Links resolved as far as the path exists. */
const resolveFolder = async (folder: string): Promise<string> => {
  const real = await realpath(folder).catch(() => undefined);
  if (real) return real;
  const parent = path.dirname(folder);
  return parent === folder ? folder : path.join(await resolveFolder(parent), path.basename(folder));
};

export const sharedFolder = (home: string) => resolveFolder(path.join(home, SHARED_SKILLS_DIR));

export const detectAgents = async (home: string): Promise<DetectedAgent[]> => {
  const present = LOCAL_SKILL_AGENTS.filter(({ configDir }) =>
    existsSync(path.join(home, configDir)),
  );
  const shared = await sharedFolder(home);
  const own = new Map(
    await Promise.all(
      present.map(
        async ({ id, skillsDir }) => [id, await resolveFolder(path.join(home, skillsDir))] as const,
      ),
    ),
  );
  return present.map(({ follows = [], id, name, readsShared }) => ({
    followed: follows.flatMap((agent) => {
      const folder = own.get(agent);
      return folder ? { agent, folder } : [];
    }),
    id,
    name,
    own: own.get(id)!,
    ...(readsShared && { shared }),
  }));
};

const ownFolders = ({ own, shared }: DetectedAgent) => (shared ? [own, shared] : [own]);

const reads = (agent: DetectedAgent, folders: Set<string>) =>
  [...ownFolders(agent), ...agent.followed.map(({ folder }) => folder)].some((folder) =>
    folders.has(folder),
  );

const foldersOf = (skills: LocalSkill[]) =>
  new Set(skills.flatMap(({ places }) => places.map(({ folder }) => folder)));

export interface SwitchOffPlan {
  /** Agents left on that lose sight of the skill, and get it in their own folder. */
  compensate: DetectedAgent[];
  /** The agent that keeps it visible to one being switched off. */
  lockedBy?: LocalSkillAgentId;
  /** Folders the skill leaves. */
  removeFrom: Set<string>;
}

/** What it takes to hide a skill from `off` and from nobody else. */
export const planSwitchOff = (
  skills: LocalSkill[],
  agents: DetectedAgent[],
  off: LocalSkillAgentId[],
): SwitchOffPlan => {
  const seen = foldersOf(skills);
  const targets = agents.filter(({ id }) => off.includes(id));
  const removeFrom = new Set(targets.flatMap(ownFolders).filter((folder) => seen.has(folder)));
  const remaining = new Set([...seen].filter((folder) => !removeFrom.has(folder)));

  const stillSeen = targets
    .flatMap(({ followed }) => followed)
    .find(({ folder }) => remaining.has(folder));
  if (stillSeen) return { compensate: [], lockedBy: stillSeen.agent, removeFrom };

  const compensate = agents.filter(
    (agent) =>
      !off.includes(agent.id) &&
      // What it only had through another agent goes with that agent.
      ownFolders(agent).some((folder) => removeFrom.has(folder)) &&
      !reads(agent, remaining),
  );
  // Its own folder is one the skill leaves, so there is nowhere to keep it for this one.
  const stuck = compensate.find(({ own }) => removeFrom.has(own));
  return { compensate, lockedBy: stuck?.id, removeFrom };
};

/** Which agents have a skill, given all its folders. */
export const agentAccess = (skills: LocalSkill[], agents: DetectedAgent[]): AgentAccess[] => {
  const seen = foldersOf(skills);
  return agents.map((agent) => {
    if (!reads(agent, seen)) return { id: agent.id, on: false };
    const { lockedBy, removeFrom } = planSwitchOff(skills, agents, [agent.id]);
    const moves =
      !lockedBy &&
      skills.some(({ places, realDir }) =>
        places.some(
          ({ entry, folder }) => removeFrom.has(folder) && path.join(folder, entry) === realDir,
        ),
      );
    return { id: agent.id, ...(lockedBy && { lockedBy }), ...(moves && { moves }), on: true };
  });
};
