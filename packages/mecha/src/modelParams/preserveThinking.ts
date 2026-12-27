import { BRANDING_PROVIDER } from '@lobechat/business-const/branding';
import {
  isClaudeModel,
  isPrefixCheckedClaudeModel,
} from '@lobechat/model-runtime/providers/anthropic/modelId';
import { isDeepSeekThinkingEligibleModel } from '@lobechat/model-runtime/providers/deepseek/modelId';
import { isKimiAlwaysPreserveThinkingModel } from '@lobechat/model-runtime/providers/moonshot/modelId';
import { ModelProvider } from 'model-bank/modelProvider';

/**
 * Models that reject or misread a history without their earlier reasoning, so
 * it is sent whatever the user chose. DeepSeek is not listed here: a V4 model
 * stops needing it once its thinking is disabled.
 */
export const isPreserveThinkingAlwaysOn = (model: string, provider: string): boolean =>
  // Kimi K2.7+ Code has preserved thinking always active and cannot opt out.
  ((provider === ModelProvider.Moonshot || provider === BRANDING_PROVIDER) &&
    isKimiAlwaysPreserveThinkingModel(model)) ||
  // Meta always uses Responses with stateless encrypted reasoning replay; the
  // opaque continuation state must survive history building and tool loops
  // independently of the user's visible-thinking preference.
  provider === ModelProvider.Meta;

export interface PreserveThinkingModelFacts {
  extendParams?: readonly string[] | null;
  model: string;
  provider: string;
  /** The model's `reasoning` ability. */
  reasoning?: boolean | null;
}

/**
 * Whether the user chooses if earlier reasoning is sent back to this model. The
 * settings form and the request resolver share this rule, so a request follows
 * exactly the models that show the switch. What an upstream does with the
 * reasoning is up to its runtime: some have no field for it and drop it.
 */
export const isPreserveThinkingConfigurable = ({
  extendParams,
  model,
  provider,
  reasoning,
}: PreserveThinkingModelFacts): boolean => {
  if (isPreserveThinkingAlwaysOn(model, provider) || isDeepSeekThinkingEligibleModel(model))
    return false;

  // Cards and model rows written while this was an extend param still declare it.
  if (extendParams?.includes('preserveThinking')) return true;

  // The branding provider picks its models one by one through their cards.
  if (provider === BRANDING_PROVIDER) return false;

  return !!reasoning;
};

/**
 * Whether the user chooses if Claude may drop replayed thinking that no longer
 * matches the conversation before it. Only the models that run this check take
 * the option, and it means nothing where earlier reasoning is not replayed.
 * @see https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 */
export const isDropMismatchedThinkingConfigurable = (facts: PreserveThinkingModelFacts): boolean =>
  isPreserveThinkingConfigurable(facts) && isPrefixCheckedClaudeModel(facts.model);

/**
 * Whether a model with this choice replays earlier reasoning: what the user
 * saved, else on. The branding provider has no default, since its deployment
 * decides how each model is served; `undefined` sends nothing. Claude is not on
 * by default either: it can refuse a history whose thinking no longer matches.
 */
export const resolvePreserveThinkingSetting = (
  saved: boolean | undefined,
  { model, provider }: { model: string; provider: string },
): boolean | undefined =>
  saved ?? (provider === BRANDING_PROVIDER || isClaudeModel(model) ? undefined : true);
