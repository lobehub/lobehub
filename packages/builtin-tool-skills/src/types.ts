export const SkillsIdentifier = 'builtin-skills';

/**
 * The identifier the skills tool shipped under before it was renamed. Persisted
 * tool calls, pending approvals and saved agent configs still carry it, so
 * renders, inspectors, executors, the server runtime and every identifier match
 * accept both, while everything new is written as {@link SkillsIdentifier}.
 */
export const LegacySkillsIdentifier = 'lobe-skills';

/** Whether a tool identifier names the skills tool, under its current or legacy id. */
export const isSkillsIdentifier = (identifier: unknown): boolean =>
  identifier === SkillsIdentifier || identifier === LegacySkillsIdentifier;

/** The current identifier for the skills tool's legacy id; any other id unchanged. */
export const normalizeSkillsIdentifier = <T>(identifier: T): T | typeof SkillsIdentifier =>
  identifier === LegacySkillsIdentifier ? SkillsIdentifier : identifier;

export const SkillsApiName = {
  execScript: 'execScript',
  exportFile: 'exportFile',
  getCommandOutput: 'getCommandOutput',
  readReference: 'readReference',
  runCommand: 'runCommand',
  activateSkill: 'activateSkill',
  createSkill: 'createSkill',
  getSkill: 'getSkill',
  listSkills: 'listSkills',
  updateSkill: 'updateSkill',
};

/**
 * The authoring APIs: the conversation's agent writes its own skills into the
 * skill registry. They act on the agent's registry, not on the run's skill
 * pool, so they are offered on a run without skills too (see
 * `SKILL_BOUND_API_NAMES`), and never to an Agent Share visitor.
 */
export const SKILL_AUTHORING_API_NAMES: ReadonlySet<string> = new Set<string>([
  SkillsApiName.createSkill,
  SkillsApiName.getSkill,
  SkillsApiName.listSkills,
  SkillsApiName.updateSkill,
]);

/** The authoring APIs that publish a new skill version. */
export const SKILL_AUTHORING_WRITE_API_NAMES: ReadonlySet<string> = new Set<string>([
  SkillsApiName.createSkill,
  SkillsApiName.updateSkill,
]);

/**
 * Skill APIs an Agent Share visitor may use. Both are pure reads of skill
 * content; WHICH skills they can reach is a separate question, answered by the
 * share's `skillGrants` allowlist inside the server runtime.
 *
 * The exec-class APIs (`runCommand` / `execScript`) stay excluded even though
 * share runs now honor the visitor's approval flow: opening skill script
 * execution to visitors is a separate decision. `exportFile` is
 * excluded because its only purpose is pulling artifacts out of an execution
 * those APIs would have started.
 *
 * Shared with the server share gate, which derives its block list as "every API of this tool that is NOT in this set" — so a newly added
 * skill API is denied to visitors by default rather than silently exposed.
 */
export const AGENT_SHARE_SKILL_API_NAMES = new Set<string>([
  SkillsApiName.activateSkill,
  SkillsApiName.readReference,
]);

export interface ActivateSkillParams {
  name: string;
}

export type ActivateSkillSource = 'agent' | 'builtin' | 'device' | 'project' | 'user';

export interface ActivateSkillState {
  description?: string;
  hasResources: boolean;
  id: string;
  name: string;
  /** Skill origin — drives the inspector label (e.g. "Activate Agent Skill"). */
  source?: ActivateSkillSource;
  /** Friendly title for UI display; falls back to `name` when unset. */
  title?: string;
}

/**
 * Activated skill info passed to execScript
 */
export interface ExecScriptActivatedSkill {
  description?: string;
  /** DB skill id; absent for filesystem/builtin activations — match by `name`. */
  id?: string;
  name: string;
}

export interface ExecScriptParams {
  /**
   * All activated skills from stepContext
   * Server will resolve zipUrls for all skills
   */
  activatedSkills?: ExecScriptActivatedSkill[];
  command: string;
  description: string;
}

export interface ExecScriptState {
  command: string;
  executionEnv?: 'device' | 'sandbox';
  /**
   * Undefined means the command was still running when the observation window
   * elapsed — mirrors `CommandResult.exitCode`.
   */
  exitCode?: number;
  outputFiles?: CommandResult['outputFiles'];
  /** The sandbox workspace was recreated before this command. */
  sessionExpiredAndRecreated?: boolean;
  /**
   * Shell handle for a still-running command, pollable via `getCommandOutput` (this tool's for a
   * sandbox command, `local-system.getCommandOutput` for a device one).
   */
  shellId?: string;
  success: boolean;
}

export interface RunCommandOptions {
  command: string;
  timeout?: number;
}

export interface CommandResult {
  /** Upstream execution errors are distinct from a command's ordinary stderr. */
  error?: unknown;
  /**
   * Where the command actually ran. Flows into the tool call's plugin state so
   * execution-target degradation is observable in the product UI.
   */
  executionEnv?: 'device' | 'sandbox';
  /**
   * Undefined means the command was still running when the observation window
   * elapsed — the formatter reports it as still running instead of completed.
   */
  exitCode?: number;
  output: string;
  /**
   * Saved-output file handles reported by the shell when stdout/stderr exceed
   * the inline preview (device runs save the full stream to disk) — the only
   * retrieval path for output the preview truncated.
   */
  outputFiles?: {
    stderr?: { path: string; size?: number; truncated?: boolean };
    stdout?: { path: string; size?: number; truncated?: boolean };
  };
  /** The sandbox workspace was recreated before this command. */
  sessionExpiredAndRecreated?: boolean;
  /**
   * Shell handle for a still-running command, pollable via
   * `local-system.getCommandOutput`.
   */
  shellId?: string;
  stderr?: string;
  success: boolean;
}

export interface RunCommandParams {
  command: string;
  description?: string;
  /** How long to wait for the command, in milliseconds; it keeps running after the wait. */
  timeout?: number;
}

export interface GetCommandOutputParams {
  /** The `shell_id` a still-running `runCommand` reported. */
  shell_id: string;
}

export interface ReadReferenceParams {
  id: string;
  path: string;
}

export interface ReadReferenceState {
  /** The skill is private: the user cannot open the reference card. */
  contentPrivate?: boolean;
  encoding: 'base64' | 'utf8';
  fileType: string;
  fullPath?: string;
  path: string;
  size: number;
}

export interface ExportFileParams {
  /**
   * The filename to use for the exported file
   */
  filename: string;
  /**
   * The path of the file in the skill execution environment to export
   */
  path: string;
}

export interface ExportFileState {
  fileId?: string;
  filename: string;
  mimeType?: string;
  size?: number;
  url?: string;
}

// ==================== Skill authoring ====================

/** Error codes the skill registry reports; anything else is an unexpected failure. */
export const AGENT_SKILL_ERROR_CODES = [
  'AGENT_NOT_FOUND',
  'FORBIDDEN',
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
  /** Why the version exists, for the run that changes the skill next. */
  note?: string | null;
  /** What changed for the user. */
  summary?: string | null;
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
  /** Required: one line on why this version exists, for the run that changes the skill next. */
  note: string;
  /** What the skill does for the user, in plain words; the version history shows it. Required of the model; released clients send none. */
  summary?: string;
}

/** What a write leaves behind: the skill and the version just published. */
export interface AgentSkillWriteState {
  /** The agent that owns the skill. Absent on results saved before it was recorded. */
  agentId?: string;
  files: string[];
  id: string;
  name: string;
  /** The skill's own page (`/skills/:id`), when the app origin is known. */
  url?: string;
  version: number;
}

export type CreateSkillState = AgentSkillWriteState;

// ==================== updateSkill ====================

/**
 * What kind of change an update makes. Guidance rather than a gate: the registry
 * records it in the version note, so the history says whether a rule was
 * generalized or one more case was only appended.
 */
export const SKILL_CHANGE_TYPES = ['generalize', 'example', 'correct'] as const;

export type SkillChangeType = (typeof SKILL_CHANGE_TYPES)[number];

export interface UpdateSkillArgs extends AgentSkillTarget {
  /** The version the change was based on; a newer version makes the update fail as stale. */
  baseVersion?: number;
  /** New `SKILL.md` body; omit to keep the current one. */
  body?: string;
  /**
   * Which change this is: `generalize` rewrites a rule so it covers both the old
   * and the new case, `example` appends a case an existing rule already covers,
   * `correct` fixes instructions that were wrong or unverifiable. Recorded in the
   * version note; never enforced.
   */
  changeType?: SkillChangeType;
  description?: string;
  files?: {
    /** Paths to delete. */
    remove?: string[];
    /** Files to add or replace, by path. */
    upsert?: AgentSkillFile[];
  };
  /**
   * Required: one line on why this version exists, for the run that changes
   * the skill next. Writes inside one operation revise that operation's version, so
   * the note says what this write adds to it.
   */
  note: string;
  /** What changes for the user, in plain words; the version history shows it. Required of the model; released clients send none. */
  summary?: string;
}

export type UpdateSkillState = AgentSkillWriteState;
