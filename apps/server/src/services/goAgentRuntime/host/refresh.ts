import type { ToolRunResult } from '@lobechat/agent-runtime';
import type { SkillMeta } from '@lobechat/context-engine';
import type { ExecuteToolRequest } from '@lobechat/proto/agent-runtime/host';

import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import type { HostKey, HostStores } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import type { HostOperation } from './operation';
import { openToolRuntime, type ToolRunFacts, type ToolStepFacts } from './runtime';

type CallRequest = Pick<
  ExecuteToolRequest,
  'apiName' | 'argumentsJson' | 'identifier' | 'source' | 'toolCallId'
>;

export interface FinishedCall {
  /** The result came long after the call. What the call knew may be old by now. */
  late?: boolean;
  operation: HostOperation;
  request: CallRequest;
  result: ToolRunResult;
  run: ToolRunFacts;
  step: ToolStepFacts;
}

/**
 * Material values that changed with a call and that Go cannot derive from its
 * result, such as the credentials a tool may name.
 */
export type RefreshMaterials = (
  call: FinishedCall,
  deployment: GoAgentRuntimeDeployment,
) => Promise<Record<string, unknown> | undefined>;

/** One patch for all the changes that calls of one batch made side by side. */
export type MergeMaterials = (
  batch: Pick<FinishedCall, 'operation' | 'run' | 'step'> & {
    /** In the order the results arrived. */
    patches: Record<string, unknown>[];
  },
  deployment: GoAgentRuntimeDeployment,
) => Promise<Record<string, unknown>>;

/** What the engine knows of the request it is about to make. */
export interface ContextLook {
  /** Remaining cache time at the previous activity, when the request was recorded. */
  cacheTtlMs?: number;
  /** Documents the conversation has text of, and which agent read it. */
  documentReads?: { agentId?: string; documentId: string }[];
  /** Offered with the request. */
  enabledToolIds: string[];
  /** Fields of `materials_json.input` the request shows, which are to be read again. */
  facts?: string[];
  /** The last summary, and the last message of the user with the one before it. */
  messages: { createdAt?: number | string; id?: string; role: string }[];
  /** Messages that name topics or documents, and the last one of the user. */
  referring?: { content: string; role: string }[];
  /** Set when a summary replaced the history the documents and skills were listed for. */
  relist?: {
    /** Skills whose text the request has. */
    activatedSkills: SkillMeta[];
    agentMode: boolean;
  };
  /** `materials_json.sandbox`. */
  sandbox?: { snapshot?: unknown };
  /** Messages of the user that the request still has. */
  visibleMessageIds: string[];
}

/** What the previous engine would find different by now, whoever changed it. */
export type LookAgain = (
  turn: Pick<FinishedCall, 'operation' | 'run' | 'step'> & { look: ContextLook },
  deployment: GoAgentRuntimeDeployment,
) => Promise<Record<string, unknown> | undefined>;

export interface RefreshServices {
  deployment: GoAgentRuntimeDeployment;
  refreshMaterials?: RefreshMaterials;
  /** Each turn has its keys in one of them. */
  stores: HostStores;
}

/** A failure is no reason to lose the result of the tool. */
export async function materialsAfter(
  { deployment, refreshMaterials }: RefreshServices,
  finished: () => FinishedCall | Promise<FinishedCall>,
) {
  if (!refreshMaterials) return;
  try {
    return await refreshMaterials(await finished(), deployment);
  } catch (error) {
    turnLog.error('Cannot refresh materials', { error });
  }
}

const keepMs = 7 * 24 * 60 * 60_000;
const startKey = (dispatchId: string): HostKey => `child:parent:${dispatchId}`;

/** Before a call starts a child: whoever hands in its answer has only the child. */
export async function keepParentCall(
  { refreshMaterials, stores }: RefreshServices,
  parent: HostOperation,
  {
    apiName,
    argumentsJson,
    dispatchId,
    identifier,
    runtimeJson,
    source,
    toolCallId,
  }: ExecuteToolRequest,
) {
  if (!refreshMaterials) return;
  const request: CallRequest = { apiName, argumentsJson, identifier, source, toolCallId };
  // The facts of the run stay sealed.
  await stores
    .storeOf(parent)
    .set(startKey(dispatchId), JSON.stringify({ request, runtimeJson }), keepMs);
}

/** What the answer of a child changes in the materials of its parent. */
export async function materialsAfterChild(
  services: RefreshServices,
  parent: HostOperation,
  dispatchId: string,
  result: ToolRunResult,
) {
  const stored = await services.stores.storeOf(parent).get(startKey(dispatchId));
  if (!stored) return;
  const { request, runtimeJson } = JSON.parse(stored);
  return materialsAfter(services, async () => {
    const runtime = await openToolRuntime(services.deployment, parent.id, runtimeJson);
    return { ...runtime, late: true, operation: parent, request, result };
  });
}
