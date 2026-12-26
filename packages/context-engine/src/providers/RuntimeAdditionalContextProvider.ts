import { escapeXmlAttr, escapeXmlContent } from '@lobechat/prompts';
import type { RuntimeAdditionalContextFragment } from '@lobechat/types';

import { BaseProcessor } from '../base/BaseProcessor';
import type { PipelineContext, ProcessorOptions } from '../types';

export interface RuntimeAdditionalContextProviderConfig {
  additionalContexts?: readonly RuntimeAdditionalContextFragment[];
}

export const renderRuntimeAdditionalContextFragment = (
  fragment: RuntimeAdditionalContextFragment,
) => {
  const attributes = Object.entries(fragment.wrapper.attributes ?? {})
    .map(([key, value]) => ` ${key}="${escapeXmlAttr(value)}"`)
    .join('');
  const content =
    fragment.content.type === 'text'
      ? escapeXmlContent(fragment.content.text)
      : fragment.content.sections
          .map((section) => {
            const value =
              section.format === 'text'
                ? escapeXmlContent(String(section.value))
                : JSON.stringify(
                    section.value,
                    null,
                    section.format === 'compact_json' ? undefined : 2,
                  )
                    .replaceAll('<', '\\u003c')
                    .replaceAll('>', '\\u003e');

            return [`<${section.tag}>`, value, `</${section.tag}>`].join(
              section.format === 'text' ? '' : '\n',
            );
          })
          .join('\n');

  return [`<${fragment.wrapper.tag}${attributes}>`, content, `</${fragment.wrapper.tag}>`].join(
    '\n',
  );
};

/** Function names providers accept: letters, digits, `_` and `-`, at most 64. */
const toolNameOf = (fragment: RuntimeAdditionalContextFragment) =>
  fragment.wrapper.tag.replaceAll(/[^\w-]/g, '_').slice(0, 64) || 'context';

export class RuntimeAdditionalContextProvider extends BaseProcessor {
  readonly name = 'RuntimeAdditionalContextProvider';

  constructor(
    private config: RuntimeAdditionalContextProviderConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const fragments = this.config.additionalContexts;
    if (!fragments?.length) return this.markAsExecuted(context);

    const asToolResult = (fragment: RuntimeAdditionalContextFragment) =>
      fragment.placement === 'virtual_tail' && fragment.presentation === 'tool_result';
    const render = (placement: RuntimeAdditionalContextFragment['placement']) =>
      fragments
        .filter((fragment) => fragment.placement === placement && !asToolResult(fragment))
        .map(renderRuntimeAdditionalContextFragment)
        .join('\n\n');
    const toolResultFragments = fragments.filter(asToolResult);

    const stableContent = render('stable_prefix');
    const tailContent = render('virtual_tail');
    if (!stableContent && !tailContent && toolResultFragments.length === 0)
      return this.markAsExecuted(context);

    const clonedContext = this.cloneContext(context);

    if (stableContent) {
      const injectionIndex = clonedContext.messages.findIndex(
        (message) => message.meta?.systemInjection === true,
      );

      if (injectionIndex === -1) {
        const firstUserIndex = clonedContext.messages.findIndex(
          (message) =>
            message.role === 'user' &&
            message.meta?.systemInjection !== true &&
            message.meta?.virtualLastUser !== true,
        );

        if (firstUserIndex !== -1) {
          const now = Date.now();
          clonedContext.messages.splice(firstUserIndex, 0, {
            content: stableContent,
            createdAt: now,
            id: `system-injection-${now}`,
            meta: { systemInjection: true },
            role: 'user',
            updatedAt: now,
          });
        }
      } else {
        const message = clonedContext.messages[injectionIndex];

        clonedContext.messages[injectionIndex] = {
          ...message,
          content:
            typeof message.content === 'string'
              ? `${stableContent}\n\n${message.content}`
              : [{ text: stableContent, type: 'text' }, ...message.content],
          updatedAt: Date.now(),
        };
      }
    }

    if (tailContent) {
      const lastIndex = clonedContext.messages.length - 1;
      const lastMessage = clonedContext.messages[lastIndex];

      if (lastMessage?.role === 'user' && lastMessage.meta?.virtualLastUser === true) {
        clonedContext.messages[lastIndex] = {
          ...lastMessage,
          content:
            typeof lastMessage.content === 'string'
              ? `${lastMessage.content}\n\n${tailContent}`
              : [...lastMessage.content, { text: tailContent, type: 'text' }],
          updatedAt: Date.now(),
        };
      } else {
        const now = Date.now();
        clonedContext.messages.push({
          content: tailContent,
          createdAt: now,
          id: `virtual-last-user-${this.name}-${now}`,
          meta: { injectType: this.name, virtualLastUser: true },
          role: 'user',
          updatedAt: now,
        });
      }
    }

    // Last, so the model reads the environment right before it answers, and
    // after any tail text: one synthetic assistant turn calling every
    // tool-result fragment, then one result per call. Ids are positional, not
    // time-based, so an unchanged fragment renders byte-identically each step.
    if (toolResultFragments.length > 0) {
      const now = Date.now();
      const calls = toolResultFragments.map((fragment, index) => ({
        content: renderRuntimeAdditionalContextFragment(fragment),
        id: `call_ctx_${index}_${toolNameOf(fragment)}`,
        name: toolNameOf(fragment),
      }));
      clonedContext.messages.push(
        {
          content: '',
          createdAt: now,
          id: `synthetic-assistant-${this.name}-${now}`,
          meta: { injectType: this.name },
          role: 'assistant',
          tool_calls: calls.map((call) => ({
            function: { arguments: '{}', name: call.name },
            id: call.id,
            type: 'function',
          })),
          updatedAt: now,
        },
        ...calls.map((call) => ({
          content: call.content,
          createdAt: now,
          id: `synthetic-tool-${this.name}-${call.id}-${now}`,
          meta: { injectType: this.name },
          role: 'tool',
          tool_call_id: call.id,
          updatedAt: now,
        })),
      );
    }

    return this.markAsExecuted(clonedContext);
  }
}
