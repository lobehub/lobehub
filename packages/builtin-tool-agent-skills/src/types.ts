export const AgentSkillsIdentifier = 'lobe-agent-skills';

export const AgentSkillsApiName = {
  createSkill: 'createSkill',
  getSkill: 'getSkill',
  listSkills: 'listSkills',
  updateSkill: 'updateSkill',
} as const;

export type AgentSkillsApiNameType = (typeof AgentSkillsApiName)[keyof typeof AgentSkillsApiName];

/** Error codes the skill registry reports; anything else is an unexpected failure. */
export const AGENT_SKILL_ERROR_CODES = [
  'AGENT_NOT_FOUND',
  'INVALID',
  'NAME_TAKEN',
  'NOT_FOUND',
  'STALE',
] as const;

export type AgentSkillErrorCode = (typeof AGENT_SKILL_ERROR_CODES)[number];

/** A file beside `SKILL.md`, by its relative path inside the skill package. */
export interface AgentSkillFile {
  /** UTF-8 text of the file. */
  content: string;
  /** Relative path, e.g. `scripts/check.py` or `references/api.md`. */
  path: string;
}

/** Picks one of this agent's skills: by `name` or by `id`. */
export interface AgentSkillTarget {
  id?: string;
  name?: string;
}

// ==================== listSkills ====================

export type ListSkillsArgs = Record<string, never>;

export interface AgentSkillListItem {
  description: string;
  id: string;
  name: string;
  version: number;
}

export interface ListSkillsState {
  skills: AgentSkillListItem[];
}

// ==================== getSkill ====================

export type GetSkillArgs = AgentSkillTarget;

export interface AgentSkillVersionItem {
  createdAt?: string;
  note?: string | null;
  version: number;
}

export interface GetSkillState {
  files: string[];
  id: string;
  name: string;
  version: number;
  versions: AgentSkillVersionItem[];
}

// ==================== createSkill ====================

export interface CreateSkillArgs {
  /** `SKILL.md` body: the instructions, without YAML frontmatter. */
  body: string;
  /** One line: what the skill does and when to use it. */
  description: string;
  /** Every script, reference or template the instructions use. */
  files?: AgentSkillFile[];
  /** Lowercase, digits and hyphens, e.g. `weekly-report`. */
  name: string;
  /** Why this version exists, shown in the version history. */
  note?: string;
}

/** What a write leaves behind: the skill and the version just published. */
export interface AgentSkillWriteState {
  files: string[];
  id: string;
  name: string;
  version: number;
}

export type CreateSkillState = AgentSkillWriteState;

// ==================== updateSkill ====================

export interface UpdateSkillArgs extends AgentSkillTarget {
  /** The version the change was based on; a newer version makes the update fail as stale. */
  baseVersion?: number;
  /** New `SKILL.md` body; omit to keep the current one. */
  body?: string;
  description?: string;
  files?: {
    /** Paths to delete. */
    remove?: string[];
    /** Files to add or replace, by path. */
    upsert?: AgentSkillFile[];
  };
  note?: string;
}

export type UpdateSkillState = AgentSkillWriteState;
