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

export async function resolveBusinessImageModel(
  _params: ResolveBusinessImageModelParams,
): Promise<ResolveBusinessImageModelResult | undefined> {
  return undefined;
}
