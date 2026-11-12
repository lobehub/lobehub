import type { AiModelChatConfig, AiModelReasoningEffortSettings, ModelAbilities } from 'model-bank';

/** The subset of a model card the model-parameter rules read (bundled bank or user-enabled list). */
export interface ModelCardFacts {
  abilities?: ModelAbilities | null;
  /** Input + output window; the server runtime reads it to decide how much output a step may reserve. */
  contextWindowTokens?: number | null;
  /** Deployment alias some providers address the model by. */
  deploymentName?: string | null;
  displayName?: string | null;
  extendParams?: string[] | null;
  id: string;
  /** Chat image resolutions the card lists (`parameters.resolution.enum`); absent means 1K / 2K / 4K. */
  imageResolutions?: string[] | null;
  knowledgeCutoff?: string | null;
  /** Largest output the card declares; the server runtime caps a step's default `max_tokens` from it. */
  maxOutput?: number | null;
  providerId: string;
  /** The card's reasoning effort control (`settings.reasoningEffort`). */
  reasoningEffort?: AiModelReasoningEffortSettings | null;
}

/** The user's own row for the model, when they edited or created one. */
export interface UserModelRowFacts {
  /** Stored as untyped JSON; a non-empty object replaces the card's abilities. */
  abilities?: unknown;
  /** The window the user set on the model; it wins over the card's when compression picks its threshold. */
  contextWindowTokens?: number | null;
  /**
   * User-configured deployment alias (`ai_models.config.deploymentName`).
   * Deployment-catalog providers (Azure, Volcengine Ark, Spark) address the
   * request model by it, so the frozen provider card merges this over the
   * bundled value and the transport injects the user's endpoint, not the
   * catalog default.
   */
  deploymentName?: string | null;
  displayName?: string | null;
  /** `[]` is an explicit opt-out from the card's params; absent falls back to the cards. */
  extendParams?: string[] | null;
  /** The row's own reasoning effort control (`settings.reasoningEffort`); absent falls back to the cards. */
  reasoningEffort?: AiModelReasoningEffortSettings | null;
}

/** What a model can take natively, as the run decided it. */
export type ModelMediaCapabilities = Pick<ModelAbilities, 'audio' | 'video' | 'vision'>;

/** What automatic context compression measures the conversation against. */
export interface CompressionModelFacts {
  /** The window the threshold is computed from: the user's own model row, else the model-bank card. */
  maxWindowToken?: number;
  /** The model-bank card's share of the window that triggers compression. */
  modelThresholdRatio?: number;
}

/**
 * Every model fact an operation read once when it was created: the cards the
 * rules match against, the user's own model row, the media capabilities and the
 * reasoning config that won the topic-pin → user-config precedence.
 *
 * Carried on `AgentState.modelRuntimeConfig` (plain JSON, like the rest of the
 * state) so all of a run's LLM attempts — first step, last step and every retry
 * in between — resolve their parameters from one snapshot. A model or effort the
 * user edits mid-run belongs to the next turn, not to this one.
 */
export interface FrozenModelFacts {
  /** The provider's card for `model` plus, when it exists, the canonical card of the same id under another provider. */
  cards: ModelCardFacts[];
  /**
   * Absent when the user's model row could not be read at creation, and on
   * operations created before it existed; each step then resolves it live.
   */
  compression?: CompressionModelFacts;
  mediaCapabilities?: ModelMediaCapabilities;
  /** The model the facts were read for; a mismatch (e.g. a compression model) means resolve live. */
  model: string;
  provider: string;
  /** Absent when the model consumes none of the user's per-model chat settings. */
  reasoningConfig?: AiModelChatConfig;
  userModelRow?: UserModelRowFacts;
}
