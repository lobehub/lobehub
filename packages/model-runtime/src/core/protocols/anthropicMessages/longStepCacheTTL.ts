import type Anthropic from '@anthropic-ai/sdk';

import type { ChatStreamPayload } from '../../../types';

/** What the Anthropic API and Bedrock request bodies share; only the fields read here. */
interface LongStepBody {
  messages: Anthropic.MessageParam[];
  output_config?: { effort?: string | null } | null;
  system?: string | Anthropic.TextBlockParam[];
  thinking?: { type: string };
  tools?: object[];
}

const LONG_STEP_EFFORTS = new Set<string | null | undefined>(['xhigh', 'max']);

/**
 * Whether one step of this request is expected to outlive Anthropic's 5-minute cache.
 *
 * The lifetime counts from the start of a request, so generation time uses it up: a step that
 * thinks for more than 5 minutes leaves the next one an expired cache, and that one writes the
 * whole context again. Steps get that long when the user raised effort above every model's default
 * (`xhigh` / `max`); without client tools there is no next step to read the cache.
 *
 * Use inputs that stay stable throughout a run to avoid switching TTLs between steps.
 */
export const expectsLongSteps = ({ output_config, thinking, tools }: LongStepBody): boolean =>
  LONG_STEP_EFFORTS.has(output_config?.effort) &&
  thinking?.type !== 'disabled' &&
  !!tools?.some((tool) => 'input_schema' in tool);

const withOneHourTTL = <T extends object>(block: T): T => {
  const cacheControl = (block as { cache_control?: Anthropic.CacheControlEphemeral | null })
    .cache_control;

  return cacheControl ? { ...block, cache_control: { ...cacheControl, ttl: '1h' } } : block;
};

/**
 * An explicit lifetime overrides long-step detection. The 5-minute default needs no wire field.
 *
 * A 1h write costs 2x the input price instead of 1.25x, a miss costs 1.25x of the whole context
 * instead of a 0.025-0.1x read. One avoided miss therefore pays for the run once the context at
 * that point is about two thirds of its final size; a run without any long step pays 60% more for
 * its cache writes.
 *
 * All breakpoints move together because a 1h entry must not follow a 5m one. Call it only for
 * upstreams known to accept `ttl`.
 * @see https://platform.claude.com/docs/en/build-with-claude/prompt-caching#1-hour-cache-duration
 */
export const withLongStepCacheTTL = <T extends LongStepBody>(
  body: T,
  ttl?: ChatStreamPayload['contextCachingTTL'],
): T => {
  const useOneHour = ttl === undefined ? expectsLongSteps(body) : ttl === '1h';
  if (!useOneHour) return body;

  return {
    ...body,
    messages: body.messages.map((message) =>
      Array.isArray(message.content)
        ? { ...message, content: message.content.map(withOneHourTTL) }
        : message,
    ),
    system: Array.isArray(body.system) ? body.system.map(withOneHourTTL) : body.system,
    tools: body.tools?.map(withOneHourTTL),
  };
};
