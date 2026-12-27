/**
 * Where the coding agents of a computer keep the skills of its user. Paths are
 * relative to the home folder and `/`-separated.
 */

export const LOCAL_SKILL_AGENT_IDS = ['claude-code', 'codex', 'cursor', 'gemini-cli'] as const;
export type LocalSkillAgentId = (typeof LOCAL_SKILL_AGENT_IDS)[number];

export interface LocalSkillAgent {
  /** It exists once the agent has been used here, which is how an agent is found. */
  configDir: string;
  /** Agents whose own folder this one reads as well, so it has whatever they have. */
  follows?: LocalSkillAgentId[];
  id: LocalSkillAgentId;
  name: string;
  readsShared?: boolean;
  /** The folder only this agent is meant to read. */
  skillsDir: string;
}

/** Read by most agents, not by Claude Code. */
export const SHARED_SKILLS_DIR = '.agents/skills';

export const LOCAL_SKILL_AGENTS: LocalSkillAgent[] = [
  {
    configDir: '.claude',
    id: 'claude-code',
    name: 'Claude Code',
    skillsDir: '.claude/skills',
  },
  {
    configDir: '.codex',
    id: 'codex',
    name: 'Codex',
    readsShared: true,
    skillsDir: '.codex/skills',
  },
  {
    configDir: '.cursor',
    follows: ['claude-code', 'codex'],
    id: 'cursor',
    name: 'Cursor',
    readsShared: true,
    skillsDir: '.cursor/skills',
  },
  {
    configDir: '.gemini',
    id: 'gemini-cli',
    name: 'Gemini CLI',
    readsShared: true,
    skillsDir: '.gemini/skills',
  },
];

/** Every folder an agent may list skills from, the shared one first. */
export const LOCAL_SKILL_DIRS = [
  SHARED_SKILLS_DIR,
  ...LOCAL_SKILL_AGENTS.map(({ skillsDir }) => skillsDir),
];
