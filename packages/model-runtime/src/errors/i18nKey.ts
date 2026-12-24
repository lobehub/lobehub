import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';

import { getErrorCodeSpec, isCloudNumericId } from './specs';

export interface RuntimeErrorI18nKey {
  /** Flat key inside `ns`, e.g. `InvalidProviderAPIKey` or `response.401`. */
  key: string;
  ns: 'error' | 'modelRuntime';
}

/** Cloud-only codes about the model itself, whose copy is in `modelRuntime`. */
const CLOUD_CODES_IN_MODEL_RUNTIME = new Set<string>([
  ChatErrorType.LobeHubModelDeprecated,
  ChatErrorType.WorkspaceModelRestricted,
]);

/**
 * Locate the localized message for an error type.
 *
 * Runtime error codes (everything in `ERROR_CODE_SPECS`) live in the dedicated
 * `modelRuntime` namespace, one key per canonical code. HTTP statuses, `Plugin*`
 * and Cloud-only `ChatErrorType` values stay in the legacy `error:response.<X>`
 * map. Deprecated aliases (`PipelineError`, `QuotaLimitReached`) resolve to their
 * canonical code so the lookup hits the key that actually exists.
 *
 * `HeteroAgentRuntimeError` is in `modelRuntime` too, although its spec is per CLI failure kind.
 *
 * Shared by the React-side `getRuntimeErrorMessage` and the non-React
 * `getMessageError` in `@lobechat/fetch-sse`, so the routing rule has a single
 * source of truth.
 */
export const getRuntimeErrorI18nKey = (code: string | number): RuntimeErrorI18nKey => {
  if (code === AgentRuntimeErrorType.HeteroAgentRuntimeError)
    return { key: code, ns: 'modelRuntime' };

  const spec = typeof code === 'string' ? getErrorCodeSpec(code) : undefined;

  const inModelRuntime =
    spec && (!isCloudNumericId(spec.numericId) || CLOUD_CODES_IN_MODEL_RUNTIME.has(spec.code));

  return inModelRuntime
    ? { key: spec.code, ns: 'modelRuntime' }
    : { key: `response.${code}`, ns: 'error' };
};
