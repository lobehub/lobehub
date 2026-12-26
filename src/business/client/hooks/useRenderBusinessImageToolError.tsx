import type { AsyncTaskError } from '@lobechat/types';
import type { ReactNode } from 'react';

export interface RenderBusinessImageToolErrorParams {
  /** Tool API name (e.g. `generateImage` or `getImageGenerationStatus`). */
  apiName?: string;
  /** Arguments passed to the image generation tool call. */
  args?: unknown;
  /** Per-generation async task errors returned by the tool, if any. */
  errors: Array<AsyncTaskError | null | undefined>;
  /** Tool message id in the conversation, when available. */
  messageId?: string;
  /** Top-level tool execution error before generation tasks were created. */
  pluginError?: unknown;
  /** Persisted requested model id from generation task metadata (used by status checks). */
  requestedModelId?: string;
  /** Tool call id from the assistant message, when available. */
  toolCallId?: string;
}

/**
 * Optional business override for rendering domain-specific error cards inside the
 * chat image generation tool render (such as quota, plan/tier access, or account-state
 * recovery cards).
 */
export function useRenderBusinessImageToolError(
  _params: RenderBusinessImageToolErrorParams,
): ReactNode {
  return null;
}
