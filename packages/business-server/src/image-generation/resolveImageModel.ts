import type { EnabledImageProviderModels } from '@/utils/defaultImageModel';

export interface ResolveBusinessImageModelParams {
  getEnabledProviderModels: () => Promise<EnabledImageProviderModels[]>;
  hasReferenceImage: boolean;
  model?: string;
  prompt: string;
  provider?: string;
  userId: string;
  workspaceId?: string;
}

export interface ResolveBusinessImageModelResult {
  model: string;
  provider: string;
  /** Original virtual or requested model id before routing, for attribution. */
  requestedModelId?: string;
}

/**
 * Whether a `(provider, model)` pair names a server-routed virtual image model that the
 * backend resolves dynamically rather than matching a concrete enabled model card upfront.
 */
export function isBusinessRoutedImageModel(_params: {
  model?: string;
  provider?: string;
}): boolean {
  return false;
}

export async function resolveBusinessImageModel(
  _params: ResolveBusinessImageModelParams,
): Promise<ResolveBusinessImageModelResult | undefined> {
  return undefined;
}
