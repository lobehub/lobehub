import type { PostHogProviderAnalyticsConfig } from '@lobehub/analytics';

type BeforeSendFn = Extract<
  NonNullable<PostHogProviderAnalyticsConfig['before_send']>,
  (...args: any[]) => any
>;
type CaptureResult = Parameters<BeforeSendFn>[0];

/**
 * Matches a non-empty `text="..."` attribute in posthog-js's `$elements_chain`
 * string, e.g. `button.btn:nth-child="1"text="Save"`. posthog-js writes the
 * attributes of each element sorted and back to back after `:`, and escapes
 * quotes inside values as `\"`, so a real `text` key always follows `:` or the
 * closing `"` of the previous value, and is never followed by `\"`. The
 * lookahead rejects an empty or whitespace-only value (`text=""`, `text="  "`),
 * matching how `$el_text` is treated.
 */
const CHAIN_TEXT_PATTERN = /[:"]text="(?!\s*")/;

const hasText = (value: unknown) => typeof value === 'string' && value.trim().length > 0;

/**
 * Whether an `$autocapture` click carries any element text.
 *
 * posthog-js sends `$elements` (an array of `{ $el_text, tag_name, ... }`) only
 * while the project's remote config leaves `elementsChainAsString` off; it always
 * sends the same chain serialized as `$elements_chain`. Check both so the filter
 * holds whichever form the project uses.
 */
const autocaptureHasText = (properties: Record<string, any>) => {
  if (hasText(properties.$el_text)) return true;

  const elements = properties.$elements;
  if (Array.isArray(elements) && elements.some((element) => hasText(element?.$el_text)))
    return true;

  const chain = properties.$elements_chain;
  return typeof chain === 'string' && CHAIN_TEXT_PATTERN.test(chain);
};

/**
 * Drops `$autocapture` clicks whose element chain has no text at all (icon
 * buttons, collapse triggers, bare containers).
 *
 * They were about half of all autocapture volume and are rarely usable in
 * analysis, while every one of them is a billed PostHog event. Clicks with text,
 * `submit` / `change` autocapture, `$rageclick`, `$heatmap`, `$dead_click` and
 * custom events pass through untouched.
 *
 * Relies on posthog-js `mask_all_text` staying off (the default). With
 * `mask_all_text: true`, posthog-js collects no `$el_text` at all, so every
 * autocapture click would look textless and be dropped; remove this filter
 * before turning that option on.
 *
 * @see https://posthog.com/docs/libraries/js/usage#amending-or-sampling-events
 */
export const dropTextlessAutocaptureClick: BeforeSendFn = (event: CaptureResult) => {
  if (!event || event.event !== '$autocapture') return event;

  const properties = event.properties ?? {};
  if (properties.$event_type !== 'click') return event;

  return autocaptureHasText(properties) ? event : null;
};
