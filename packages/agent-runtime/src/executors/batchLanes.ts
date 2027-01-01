import type { ChatToolPayload } from '@lobechat/types';

import type { AgentState } from '../types';
import { isTodoMutationCall } from '../utils';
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
 * emission order; the lanes of a phase run concurrently, and the second phase
 * starts once the first has settled. The flags live on the manifest API
 * entry, so they are read from the same effective map the run context exposes
 * to executors.
 *
 * - calls to an API marked `runsFirst` make up the first phase, everything
 *   else the second;
 * - every call to an API marked `ordered` shares one lane, and so does every
 *   todo mutation (each must read the list the previous one produced);
 * - calls to one tool that name the same resource through `serializeBy` (the
 *   same file path) share a lane, across that tool's APIs;
 * - everything else gets a lane of its own.
 */
export const planBatchLanes = (
  state: AgentState,
  toolsCalling: ChatToolPayload[],
): ChatToolPayload[][][] => {
  const manifestMap = selectEffectiveToolManifestMap(state) as Record<string, any>;
  const first: ChatToolPayload[][] = [];
  const ordered: ChatToolPayload[] = [];
  const serialized = new Map<string, ChatToolPayload[]>();
  const lanes: ChatToolPayload[][] = [ordered];

  for (const tool of toolsCalling) {
    const apis = manifestMap[tool.identifier]?.api as
      | Array<{ name?: string; ordered?: boolean; runsFirst?: boolean; serializeBy?: string }>
      | undefined;
    const api = apis?.find((item) => item.name === tool.apiName);

    if (api?.runsFirst === true) {
      first.push([tool]);
      continue;
    }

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

  return [first, lanes.filter((lane) => lane.length > 0)];
};
