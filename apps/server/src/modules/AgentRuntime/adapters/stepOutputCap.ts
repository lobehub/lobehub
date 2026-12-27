import type { ModelCardFacts } from '@lobechat/types';

/**
 * Default output budget of one server-runtime LLM step.
 *
 * Without an explicit `max_tokens`, providers fall back to the model's full
 * output window, 128k tokens for the current Claude models. At ~100 tok/s that
 * is ~1300s, close to the whole step invocation budget, so one long step can
 * outlive the invocation and be stopped mid-stream with nothing to show for
 * the full upstream output. 64k leaves room for long answers and ends within
 * ~640s.
 *
 * Best effort: a provider that manages the output length itself drops the
 * value (the ChatGPT subscription backend rejects `max_output_tokens`), and
 * the invocation deadline stop still bounds such a step.
 */
export const STEP_MAX_OUTPUT_TOKENS = 64_000;

/**
 * The same budget at `high` reasoning effort and above, where thinking alone
 * can use up 64k and leave nothing for the answer.
 *
 * Sized by the least time a step can get: the inline loop starts one up to 450s
 * into the 1800s invocation, and the call is stopped 60s before the kill, which
 * leaves 1290s. Observed 64k steps ran at ~100 tok/s, so 96k takes ~945s, and
 * still fits when the provider slows to ~75 tok/s. The full 128k would need
 * ~99 tok/s, with no margin left.
 */
export const HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS = 96_000;

const HIGH_EFFORT_LEVELS = new Set(['high', 'xhigh', 'max']);

/**
 * Providers may count `max_tokens` against the context window and reject the
 * request when input plus output exceed it. Raise the budget only where it
 * takes at most a quarter of the window, so a long conversation still fits.
 */
const HIGH_EFFORT_MIN_CONTEXT_WINDOW = HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS * 4;

interface ResolveStepMaxTokensInput {
  /** Frozen model cards of the run: the provider's own card, then the canonical one. */
  cards?: ModelCardFacts[];
  model: string;
  provider: string;
  /** The effort this request is sent with, card default included. */
  reasoningEffort?: string;
  /** `max_tokens` the agent configured (only set when the user enabled the limit). */
  requested?: number;
}

/**
 * The `max_tokens` a step should send when the agent sets none, or `undefined`
 * to leave the request unchanged.
 *
 * Only models declaring more than the budget are capped: a model with a smaller
 * window keeps the provider default, so no request starts sending a value its
 * provider might reject. An explicit user limit wins.
 */
export const resolveStepMaxTokens = ({
  cards,
  model,
  provider,
  reasoningEffort,
  requested,
}: ResolveStepMaxTokensInput): number | undefined => {
  if (typeof requested === 'number') return undefined;

  const matches = (card: ModelCardFacts) => card.id === model || card.deploymentName === model;
  // The LobeHub provider's own card may omit a window; the canonical card of
  // the same model id still declares it.
  const readWindow = (key: 'contextWindowTokens' | 'maxOutput') =>
    cards?.find((card) => card.providerId === provider && matches(card))?.[key] ??
    cards?.find((card) => matches(card) && card[key])?.[key];

  const isRaised =
    !!reasoningEffort &&
    HIGH_EFFORT_LEVELS.has(reasoningEffort) &&
    (readWindow('contextWindowTokens') ?? 0) >= HIGH_EFFORT_MIN_CONTEXT_WINDOW;
  const cap = isRaised ? HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS : STEP_MAX_OUTPUT_TOKENS;

  const maxOutput = readWindow('maxOutput');
  if (!maxOutput || maxOutput <= cap) return undefined;
  return cap;
};
