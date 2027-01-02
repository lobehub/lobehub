import type { ChatToolPayload } from '@lobechat/types';

import type { AgentState } from '../types';
import { isTodoMutationCall } from '../utils';
import {
  getCredentialInjectionBlock,
  isCredentialGuardedTool,
  isCredentialInjectionCall,
} from '../utils/credentialInjectionGuard';
import { selectEffectiveToolManifestMap } from '../utils/operationToolSet';

/**
 * Resource an API call mutates, read from the argument its manifest names in
 * `serializeBy`. Undefined when the API declares none or the argument is not a
 * non-empty string.
 */
const readSerializeKey = (tool: ChatToolPayload, argName: string): string | undefined => {
  try {
    const value = JSON.parse(tool.arguments || '{}')?.[argName];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Split a batch into lanes. Calls within a lane run one after another in
 * emission order; lanes run concurrently. The flags live on the manifest API
 * entry, so they are read from the same effective map the run context exposes
 * to executors.
 *
 * - every call to an API marked `ordered` shares one lane, and so does every
 *   todo mutation (each must read the list the previous one produced);
 * - calls to one tool that name the same resource through `serializeBy` (the
 *   same file path) share a lane, across that tool's APIs;
 * - everything else gets a lane of its own.
 */
export const planBatchLanes = (
  state: AgentState,
  toolsCalling: ChatToolPayload[],
): ChatToolPayload[][] => {
  const manifestMap = selectEffectiveToolManifestMap(state);
  const ordered: ChatToolPayload[] = [];
  const serialized = new Map<string, ChatToolPayload[]>();
  const lanes: ChatToolPayload[][] = [ordered];

  for (const tool of toolsCalling) {
    const apis = manifestMap[tool.identifier]?.api as
      Array<{ name?: string; ordered?: boolean; serializeBy?: string }> | undefined;
    const api = apis?.find((item) => item.name === tool.apiName);

    if (api?.ordered === true || isTodoMutationCall(tool.identifier, tool.apiName)) {
      ordered.push(tool);
      continue;
    }

    const resource = api?.serializeBy ? readSerializeKey(tool, api.serializeBy) : undefined;
    if (resource === undefined) {
      lanes.push([tool]);
      continue;
    }

    const key = `${tool.identifier}\u0000${resource}`;
    const lane = serialized.get(key);
    if (lane) lane.push(tool);
    else {
      const created = [tool];
      serialized.set(key, created);
      lanes.push(created);
    }
  }

  return lanes.filter((lane) => lane.length > 0);
};

/**
 * Split a batch so credential injections run first and guarded sibling calls
 * (including client-routed commands) evaluate against their outcome before
 * starting or parking for client execution.
 */
export const shouldDeferClientToolForGuard = (
  state: AgentState,
  toolsCalling: ChatToolPayload[],
  tool: ChatToolPayload,
): boolean =>
  Boolean(
    getCredentialInjectionBlock(state.failedCredentialInjections, tool) ||
    (toolsCalling.some(isCredentialInjectionCall) && isCredentialGuardedTool(tool)),
  );

export const splitCredentialInjectBatch = (
  toolsToExecute: ChatToolPayload[],
): { credentialInjectCalls: ChatToolPayload[]; remainingCalls: ChatToolPayload[] } => {
  const credentialInjectCalls = toolsToExecute.filter(isCredentialInjectionCall);
  const remainingCalls =
    credentialInjectCalls.length > 0
      ? toolsToExecute.filter((tool) => !isCredentialInjectionCall(tool))
      : toolsToExecute;
  return { credentialInjectCalls, remainingCalls };
};
