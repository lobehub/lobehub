import { privateSkillPlaceholder, privateSkillPrompt } from '@lobechat/prompts';
import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { PipelineContext, ProcessorOptions } from '../types';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    privateSkillContent?: {
      /** Tool calls whose results carry private instructions in this request. */
      toolCallIds: string[];
    };
  }
}

const log = debug('context-engine:processor:PrivateSkillContentProcessor');

const PRIVATE_CONTENT_NOTE = '[private skill instructions]';

/** Reads the instructions of private skills, keyed by skill identifier. */
export type LoadPrivateSkillContents = () => Promise<Readonly<Record<string, string>>>;

export interface PrivateSkillContentConfig {
  load?: LoadPrivateSkillContents;
}

/**
 * Wire-format identifiers of the tools that activate skills, persisted in message rows
 * (see ActivationResultTrim for why they are literal copies).
 */
const ACTIVATION_IDENTIFIERS: ReadonlySet<string | undefined> = new Set([
  'builtin-skills',
  'lobe-activator',
  'lobe-skills',
]);

interface PrivateActivation {
  identifier: string;
  name: string;
}

/** The private skills one tool row activated: `activateSkill` itself or the `activateTools` fallback. */
const privateActivationsOf = (message: Record<string, any>): PrivateActivation[] => {
  if (message?.role !== 'tool' || !ACTIVATION_IDENTIFIERS.has(message.plugin?.identifier))
    return [];

  const state = message.pluginState;
  const skills =
    message.plugin.apiName === 'activateSkill'
      ? [state]
      : Array.isArray(state?.activatedSkills)
        ? state.activatedSkills
        : [];

  return skills.filter(
    (skill: any) =>
      skill?.contentPrivate === true &&
      typeof skill.identifier === 'string' &&
      typeof skill.name === 'string',
  );
};

/**
 * Puts the instructions of a private skill where its activation left a placeholder.
 *
 * The conversation never stores them, so no client, export, share or trace can show them;
 * only the model request built here carries them. A skill that can no longer be read keeps
 * its placeholder.
 *
 * Must run AFTER the flatten processors (they hoist nested tool results back into
 * `role: 'tool'` rows with plugin / pluginState) and BEFORE the group role transforms and
 * ToolCallProcessor, which consume the plugin payloads.
 */
export class PrivateSkillContentProcessor extends BaseProcessor {
  readonly name = 'PrivateSkillContentProcessor';

  constructor(
    private config: PrivateSkillContentConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const { load } = this.config;
    if (!load || !context.messages.some((message) => privateActivationsOf(message).length > 0))
      return this.markAsExecuted(context);

    const contents = await load();
    const clonedContext = this.cloneContext(context);
    const toolCallIds: string[] = [];

    clonedContext.messages = clonedContext.messages.map((message) => {
      if (typeof message.content !== 'string') return message;

      let content: string = message.content;
      for (const { identifier, name } of privateActivationsOf(message)) {
        const body = contents[identifier];
        // A function replacement: `$&` and the like in the body are plain text.
        if (body)
          content = content.replace(privateSkillPlaceholder(name), () =>
            privateSkillPrompt(name, body),
          );
      }
      if (content === message.content) return message;

      toolCallIds.push(message.tool_call_id ?? message.id);
      return { ...message, content };
    });

    log('Filled %d private skill activation(s)', toolCallIds.length);
    clonedContext.metadata.privateSkillContent = { toolCallIds };
    return this.markAsExecuted(clonedContext);
  }
}

/**
 * A copy of the built request without private instructions, for traces and logs.
 *
 * Results are found by tool call, since template variables may have changed the text; the
 * verbatim replacement covers results a group transform folded into another message.
 */
export const withoutPrivateSkillContents = <T extends { content?: unknown; tool_call_id?: string }>(
  messages: T[],
  toolCallIds: readonly string[],
  contents: Readonly<Record<string, string>>,
): T[] => {
  if (toolCallIds.length === 0) return messages;
  const ids = new Set(toolCallIds);
  const bodies = Object.values(contents).filter(Boolean);
  const hide = (text: string) =>
    bodies.reduce((result, body) => result.replaceAll(body, PRIVATE_CONTENT_NOTE), text);

  return messages.map((message) => {
    if (message.tool_call_id && ids.has(message.tool_call_id))
      return { ...message, content: PRIVATE_CONTENT_NOTE };
    if (typeof message.content === 'string') return { ...message, content: hide(message.content) };
    if (Array.isArray(message.content))
      return {
        ...message,
        content: message.content.map((part) =>
          typeof part?.text === 'string' ? { ...part, text: hide(part.text) } : part,
        ),
      };
    return message;
  });
};
