/** Input kinds, beyond text, that the refused request carries. */
export type ModelFallbackModality = 'audio' | 'image' | 'video';

export interface ResolveModelFallbackParams {
  /** What another model has to read to answer the same request. */
  modalities: ModelFallbackModality[];
  model: string;
  provider: string;
  userId?: string;
  workspaceId?: string;
}

/**
 * Another model for a request that a screening in front of `model` blocked before the model saw
 * it. The deployment decides which model that is; without an answer the block is reported.
 */
export async function resolveModelFallback(
  _params: ResolveModelFallbackParams,
): Promise<{ model: string; provider: string } | undefined> {
  return undefined;
}
