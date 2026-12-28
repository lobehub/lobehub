import type { BuiltinServerRuntimeOutput, SkillVersionOrigin } from '@lobechat/types';

import { LEARNING_LOG_PATH } from '../learningLog';
import {
  AGENT_SKILL_ERROR_CODES,
  type AgentSkillErrorCode,
  type AgentSkillFile,
  type AgentSkillListItem,
  type AgentSkillTarget,
  type AgentSkillVersionItem,
  type AgentSkillWriteState,
  type CreateSkillArgs,
  type GetSkillArgs,
  type GetSkillState,
  type ListSkillsArgs,
  type ListSkillsState,
  type UpdateSkillArgs,
} from '../types';

/** A skill as the runtime lists it. */
export type AgentSkillSummary = AgentSkillListItem;

/** A skill read in full: its `SKILL.md` body, every file and the version history. */
export interface AgentSkillDetail extends AgentSkillSummary {
  body: string;
  files: AgentSkillFile[];
  versions: AgentSkillVersionItem[];
}

/** The skill after a write, at the version just published. */
export interface AgentSkillWriteResult extends AgentSkillSummary {
  /** Paths of the files beside `SKILL.md`. */
  files: string[];
  /** The skill's own page (`/skills/:id`), when the app origin is known. */
  url?: string;
}

/**
 * The skill registry, as the authoring APIs need it. Each method throws an error
 * carrying a `code` from {@link AGENT_SKILL_ERROR_CODES} when the registry
 * refuses the call.
 */
export interface SkillAuthoringService {
  createSkill: (
    params: CreateSkillArgs & { agentId: string; origin?: SkillVersionOrigin },
  ) => Promise<AgentSkillWriteResult>;
  getSkill: (params: AgentSkillTarget & { agentId: string }) => Promise<AgentSkillDetail>;
  listSkills: (params: { agentId: string }) => Promise<AgentSkillSummary[]>;
  updateSkill: (
    params: UpdateSkillArgs & { agentId: string; origin?: SkillVersionOrigin },
  ) => Promise<AgentSkillWriteResult>;
}

export interface SkillAuthoringContext {
  agentId?: string | null;
  operationId?: string | null;
}

const ERROR_HINTS: Record<AgentSkillErrorCode, string> = {
  AGENT_NOT_FOUND: 'Skills can only be written for the agent of this conversation.',
  FORBIDDEN:
    "The user has no edit access to this agent, so its skills can't be changed; tell the user instead of retrying.",
  INVALID: 'Fix the arguments and call again.',
  NAME_TAKEN:
    'Read it with getSkill and change it with updateSkill instead of creating a near-duplicate, or pick a different name if it is really a different skill.',
  NOT_FOUND: "Call listSkills to see this agent's skills.",
  STALE:
    'Call getSkill again, reapply your change on the latest body and files, and retry updateSkill with the new version as baseVersion.',
};

/** Longest current text a stale update answers with; past it the model reads the skill again. */
const MAX_LATEST_CHARS = 30_000;

interface LatestText {
  content: string;
  path: string;
  version: number;
}

/**
 * The text a refused update clashed with, as the registry reports it on a
 * `STALE` error. Answering with it saves the extra read, during which another
 * run could publish once more and refuse the retry as well.
 */
const resolveLatestText = (error: unknown): LatestText | undefined => {
  const latest = (error as { latest?: Partial<LatestText> } | undefined)?.latest;
  return typeof latest?.content === 'string' &&
    typeof latest.path === 'string' &&
    typeof latest.version === 'number' &&
    latest.content.length <= MAX_LATEST_CHARS
    ? (latest as LatestText)
    : undefined;
};

const describeStaleUpdate = ({ content, path, version }: LatestText) =>
  [
    `Below is ${path} as version ${version} has it. Redo your change on this text and call updateSkill again right away with baseVersion ${version}; there is no need to call getSkill.`,
    `<latest path="${escapeAttr(path)}" version="${version}">`,
    content,
    '</latest>',
  ].join('\n');

const resolveErrorCode = (error: unknown): AgentSkillErrorCode | undefined => {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && (AGENT_SKILL_ERROR_CODES as readonly string[]).includes(code)
    ? (code as AgentSkillErrorCode)
    : undefined;
};

/** A string argument with something in it; models sometimes omit or mistype required ones. */
const isFilled = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const escapeAttr = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

/** Above this many files, results give their number and a skill that collects notes is pointed out. */
const MANY_FILES = 25;

const describeFiles = (files: string[]) => {
  if (files.length === 0) return 'SKILL.md only';
  if (files.length > MANY_FILES) return `SKILL.md and ${files.length} other files`;
  return ['SKILL.md', ...files].join(', ');
};

/**
 * Tells an agent that keeps adding notes to a large skill where they belong.
 * Every write publishes the whole package again, so a skill used as a notebook
 * gets slower with each note.
 */
const describeNotesPlace = (files: string[], upserts: AgentSkillFile[] = []) =>
  files.length > MANY_FILES &&
  upserts.some(({ path }) => path !== LEARNING_LOG_PATH && /\.(?:md|mdx|txt)$/i.test(path))
    ? ' If you are adding notes, records or findings: keep the next ones in a document (createDocument) or a knowledge base and name it in SKILL.md, instead of adding files to this skill. Leave the existing files unless the user asks to move them.'
    : '';

/**
 * Lets the agent hand the user a link that opens the skill. The skill's name is
 * the link text: a bare URL, or a generic word like "link", renders as a chip
 * that says nothing about which skill it opens.
 */
const describeLink = (name: string, url?: string) =>
  url
    ? ` When you tell the user about the skill, write its name as a Markdown link to its page, [${name}](${url}), not the name followed by the URL or a separate "link".`
    : '';

/**
 * Runs the skills tool's authoring APIs (`listSkills` / `getSkill` /
 * `createSkill` / `updateSkill`) on top of an injected skill registry.
 *
 * Use when:
 * - A chat agent authors or edits its own skills (`SKILL.md` plus files).
 *
 * Expects:
 * - The operation context provides the conversation's `agentId`.
 *
 * Returns:
 * - Model-facing `content` and result-domain `state`; failures carry the
 *   registry error code as `error.type` and a recovery hint in `content`.
 */
export class SkillAuthoringRuntime {
  constructor(private service: SkillAuthoringService) {}

  private resolveAgentId(context?: SkillAuthoringContext) {
    return context?.agentId || undefined;
  }

  /** Both texts of a version are asked for at once, so a write is repeated at most once. */
  private missingVersionText(args: { note?: string; summary?: string }) {
    const missing = [
      !isFilled(args.summary) &&
        'summary: one plain sentence for the user on what the skill does differently (the version history shows it)',
      !isFilled(args.note) &&
        'note: one line on why this version exists, for the run that changes the skill next',
    ].filter(Boolean);
    return missing.length > 0 ? this.invalidResult(`Pass ${missing.join('; ')}.`) : undefined;
  }

  private origin(agentId: string, context?: SkillAuthoringContext): SkillVersionOrigin {
    return {
      agentId,
      kind: 'agent',
      ...(context?.operationId ? { operationId: context.operationId } : {}),
    };
  }

  private noAgentResult(): BuiltinServerRuntimeOutput {
    const message = 'Cannot manage skills without an agent: this conversation has no agent.';
    return {
      content: message,
      error: { message, type: 'AGENT_NOT_FOUND' },
      success: false,
    };
  }

  private invalidResult(message: string): BuiltinServerRuntimeOutput {
    return { content: message, error: { message, type: 'INVALID' }, success: false };
  }

  private errorResult(error: unknown): BuiltinServerRuntimeOutput {
    const code = resolveErrorCode(error);
    const message = error instanceof Error ? error.message : String(error);
    const latest = code === 'STALE' ? resolveLatestText(error) : undefined;
    const hint = latest ? describeStaleUpdate(latest) : code && ERROR_HINTS[code];
    return {
      content: hint ? `${message} ${hint}` : message,
      error: { message, type: code ?? 'SkillRegistryError' },
      success: false,
    };
  }

  private hasTarget(target: AgentSkillTarget) {
    return isFilled(target.id) || isFilled(target.name);
  }

  listSkills = async (
    _args: ListSkillsArgs | undefined,
    context?: SkillAuthoringContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const agentId = this.resolveAgentId(context);
    if (!agentId) return this.noAgentResult();

    try {
      const skills = await this.service.listSkills({ agentId });
      const state: ListSkillsState = {
        skills: skills.map(({ description, id, name, version }) => ({
          description,
          id,
          name,
          version,
        })),
      };

      if (skills.length === 0)
        return {
          content: 'This agent has no skills yet. Create one with createSkill.',
          state,
          success: true,
        };

      return {
        content: [
          `This agent has ${skills.length} skill${skills.length === 1 ? '' : 's'}:`,
          ...skills.map(
            (skill) => `- ${skill.name} (v${skill.version}, id: ${skill.id}): ${skill.description}`,
          ),
        ].join('\n'),
        state,
        success: true,
      };
    } catch (error) {
      return this.errorResult(error);
    }
  };

  getSkill = async (
    args: GetSkillArgs,
    context?: SkillAuthoringContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const agentId = this.resolveAgentId(context);
    if (!agentId) return this.noAgentResult();
    if (!this.hasTarget(args ?? {})) return this.invalidResult('Pass the skill name or id.');

    try {
      const skill = await this.service.getSkill({ agentId, id: args.id, name: args.name });
      const state: GetSkillState = {
        files: skill.files.map((file) => file.path),
        id: skill.id,
        name: skill.name,
        version: skill.version,
        versions: skill.versions,
      };

      const lines = [
        `<skill name="${escapeAttr(skill.name)}" id="${escapeAttr(skill.id)}" version="${skill.version}">`,
        `<description>${skill.description}</description>`,
        '<file path="SKILL.md">',
        skill.body,
        '</file>',
        ...skill.files.flatMap((file) => [
          `<file path="${escapeAttr(file.path)}">`,
          file.content || '(empty or binary; not shown)',
          '</file>',
        ]),
      ];
      if (skill.versions.length > 0)
        lines.push(
          '<versions>',
          ...skill.versions.map(
            (item) =>
              `v${item.version}${item.note || item.summary ? `: ${item.note || item.summary}` : ''}`,
          ),
          '</versions>',
        );
      lines.push('</skill>', `To change it, call updateSkill with baseVersion ${skill.version}.`);

      return { content: lines.join('\n'), state, success: true };
    } catch (error) {
      return this.errorResult(error);
    }
  };

  createSkill = async (
    args: CreateSkillArgs,
    context?: SkillAuthoringContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const agentId = this.resolveAgentId(context);
    if (!agentId) return this.noAgentResult();

    const missing = (['name', 'description', 'body'] as const).filter(
      (key) => !isFilled(args?.[key]),
    );
    if (missing.length > 0)
      return this.invalidResult(
        `Pass ${missing.join(', ')}: createSkill needs name, description and body (the SKILL.md instructions) in the same call.`,
      );

    const missingText = this.missingVersionText(args);
    if (missingText) return missingText;

    try {
      const skill = await this.service.createSkill({
        ...args,
        agentId,
        note: args.note.trim(),
        origin: this.origin(agentId, context),
        summary: args.summary?.trim(),
      });
      const state: AgentSkillWriteState = {
        agentId,
        files: skill.files,
        id: skill.id,
        name: skill.name,
        ...(skill.url ? { url: skill.url } : {}),
        version: skill.version,
      };

      return {
        content: `Created skill "${skill.name}" (version ${skill.version}, id: ${skill.id}) with ${describeFiles(skill.files)}.${describeLink(skill.name, skill.url)}`,
        state,
        success: true,
      };
    } catch (error) {
      return this.errorResult(error);
    }
  };

  updateSkill = async (
    args: UpdateSkillArgs,
    context?: SkillAuthoringContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const agentId = this.resolveAgentId(context);
    if (!agentId) return this.noAgentResult();
    if (!this.hasTarget(args ?? {}))
      return this.invalidResult('Pass the name or id of the skill to update.');

    const missingText = this.missingVersionText(args);
    if (missingText) return missingText;

    try {
      const skill = await this.service.updateSkill({
        ...args,
        agentId,
        note: args.note.trim(),
        origin: this.origin(agentId, context),
        summary: args.summary?.trim(),
      });
      const state: AgentSkillWriteState = {
        agentId,
        files: skill.files,
        id: skill.id,
        name: skill.name,
        ...(skill.url ? { url: skill.url } : {}),
        version: skill.version,
      };

      return {
        content: `Updated skill "${skill.name}" to version ${skill.version}; it now has ${describeFiles(skill.files)}.${describeNotesPlace(skill.files, args.files?.upsert)}${describeLink(skill.name, skill.url)}`,
        state,
        success: true,
      };
    } catch (error) {
      return this.errorResult(error);
    }
  };
}
