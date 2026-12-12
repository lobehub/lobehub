import type {
  RuntimeAdditionalContextFragment,
  RuntimeAdditionalContextValue,
} from '@lobechat/types';

import type { RunContext } from '../types/run.type';

/**
 * A run's public contexts as the fragments the context engine renders. The API
 * names the parts after what the caller means (`tail`, `tool_result`); the
 * engine's own vocabulary stays internal.
 */
export const toContextFragments = (contexts: RunContext[]): RuntimeAdditionalContextFragment[] =>
  contexts.map((context) => {
    const placement = context.placement === 'prefix' ? 'stable_prefix' : 'virtual_tail';
    return {
      content:
        typeof context.content === 'string'
          ? { text: context.content, type: 'text' }
          : {
              sections: context.content.map((section) => ({
                format: section.format ?? 'json',
                tag: section.tag,
                // Validated as JSON on the way in; the engine only serializes it.
                value: (section.value ?? null) as RuntimeAdditionalContextValue,
              })),
              type: 'sections',
            },
      placement,
      ...(placement === 'virtual_tail' && {
        presentation: context.presentation ?? 'tool_result',
      }),
      wrapper: {
        ...(context.attributes && { attributes: context.attributes }),
        tag: context.name,
      },
    };
  });
