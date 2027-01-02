import type { EnabledImageProviderModels } from '@/utils/defaultImageModel';

export interface ResolveBusinessImageSizingParams {
  aspectRatio?: string;
  height?: number;
  resolution?: string;
  size?: string;
  width?: number;
}

export interface ResolveBusinessImageModelParams {
  getEnabledProviderModels: () => Promise<EnabledImageProviderModels[]>;
  hasReferenceImage: boolean;
  /** Validated sizing fields extracted from caller params, when present. */
  imageParams?: ResolveBusinessImageSizingParams;
  model?: string;
  prompt: string;
  provider?: string;
  /** Distinct non-empty reference image URLs across `imageUrl` and `imageUrls`. */
  referenceImageCount: number;
  /** Only server-managed provider configuration may be used, including during routing. */
  serverManagedOnly?: boolean;
  userId: string;
  /** The user's own request, when the caller (e.g. the chat image tool) supplied it. */
  userRequest?: string;
  workspaceId?: string;
}

export interface ResolveBusinessImageModelResult {
  model: string;
  /**
   * Generation params the routed model must run with. They replace caller params with the same
   * key, because a caller of a routed virtual model cannot know which concrete model runs.
   */
  overrideParams?: Record<string, unknown>;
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
