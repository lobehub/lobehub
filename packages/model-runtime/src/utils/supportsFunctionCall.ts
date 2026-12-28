import { isGoogleImageResponseModel } from '../providers/google/modelId';

/**
 * Whether to offer tools to a model. Gemini image models (Nano Banana) never get any: Google takes
 * no function declarations for them, so tools described in the prompt only lead the model to call
 * one it was never given, and the turn ends with no output. This wins over the declared ability,
 * which aggregators and fetched model lists get wrong.
 *
 * For every other model a declared ability decides, and metadata that says nothing means "yes":
 * many cards leave the ability out, and a custom model has no card.
 */
export const supportsFunctionCall = (
  model: string,
  abilities?: { functionCall?: boolean } | null,
): boolean => !isGoogleImageResponseModel(model) && (abilities?.functionCall ?? true);
