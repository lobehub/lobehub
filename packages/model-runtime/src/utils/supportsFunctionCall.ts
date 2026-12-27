import { isGoogleImageResponseModel } from '../providers/google/modelId';

/**
 * Whether to offer tools to a model. Metadata that says nothing means "yes": many cards leave the
 * ability out, and a custom model has no card. Image-output models are the exception: their
 * provider takes no function declarations, so tools described in the prompt only lead the model
 * to call one it was never given, and the turn ends with no output.
 */
export const supportsFunctionCall = (
  model: string,
  abilities?: { functionCall?: boolean; imageOutput?: boolean } | null,
): boolean =>
  abilities?.functionCall ?? !(abilities?.imageOutput || isGoogleImageResponseModel(model));
