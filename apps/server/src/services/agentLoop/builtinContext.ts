import {
  extractActivatedSkillsFromMessages,
  isTodoMutationCall,
  normalizeTodosState,
} from '@lobechat/agent-runtime';
import { SkillsIdentifier } from '@lobechat/builtin-tool-skills';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { isDeviceCapablePlan, type StepActivatedSkill } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import { eq } from 'drizzle-orm';

import { ProjectModel } from '@/database/models/project';
import { topics } from '@/database/schemas';
import { ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import type { Plan, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { resolveTurnProjectId } from '../aiAgent/pipeline/topicProject';
import type { ToolExecutionResult } from '../toolExecution/types';
import { type BuiltinEvidence, builtinEvidence, readTodoReceipt } from './execution/toolRequests';
import { turnHistory } from './loadSpine';
import type { PlanTurn } from './plan';
import type { HostSources } from './sources';
import { decode, fenced, type LockedTurn, revoked, sha256 } from './state';

function skillRef(skill?: Record<string, unknown> | StepActivatedSkill) {
  if (typeof skill?.name !== 'string' || !skill.name.trim()) return;
  return { name: skill.name, ...(typeof skill.id === 'string' && skill.id && { id: skill.id }) };
}

export function historicalSkills(turn: PlanTurn, userId: string, workspace: boolean) {
  const selected = turn.priorMessages?.filter(
    (m) => !workspace || m.role === 'compressedGroup' || ('userId' in m && m.userId === userId),
  );
  if (!selected?.length) return;
  return extractActivatedSkillsFromMessages(selected)?.flatMap((s) => skillRef(s) ?? []);
}

export function collectBuiltinEvidence(
  tool: ToolDefinition,
  callId: string,
  iterationNo: number,
  result: ToolExecutionResult,
): BuiltinEvidence | undefined {
  if (
    !result.success ||
    tool.executor !== 'adapter' ||
    tool.scopes[0] !== 'builtin' ||
    tool.scopes[1] !== 'builtin'
  )
    return;
  const activation =
    tool.namespace === SkillsIdentifier && tool.apiName === 'activateSkill'
      ? skillRef(result.state)
      : undefined;
  const work = result.workRegistration
    ? {
        identifier: tool.namespace,
        apiName: tool.apiName,
        callId,
        iterationNo,
        intent: result.workRegistration,
      }
    : undefined;
  const todo =
    isTodoMutationCall(tool.namespace, tool.apiName) && normalizeTodosState(result.state?.todos, '')
      ? { callId }
      : undefined;
  if (activation || work || todo) return { activation, work, todo };
}

async function activatedSkills(turn: LockedTurn, sources?: HostSources) {
  const refs = await builtinEvidence(turn.db, turn.row, turn.row.id, 'activation');
  const active = new Map<string, StepActivatedSkill>();
  // Reactivation changes priority, including after a worker restart.
  for (const ref of [...(sources?.activatedSkills ?? []), ...refs.map((row) => row.data)]) {
    const key = ref.id ?? ref.name;
    active.delete(key);
    active.set(key, ref);
  }
  return active.size ? [...active.values()] : undefined;
}

// Reconstruct only callable builtins from the authorized plan. Deferred
// tools use the catalog path which rebuilds and revalidates their grants.
function effectiveManifests(tools: Plan['tools']) {
  const map = new Map<string, LobeToolManifest>();
  for (const tool of tools) {
    if (tool.scopes[0] !== 'builtin' || tool.scopes[1] !== 'builtin') continue;
    let manifest = map.get(tool.namespace);
    if (!manifest) {
      manifest = {
        identifier: tool.namespace,
        type: 'builtin',
        api: [],
        meta: { title: tool.namespace },
      };
      map.set(tool.namespace, manifest);
    }
    manifest.api.push({
      description: tool.description,
      name: tool.apiName,
      parameters: JSON.parse(tool.schemaJson || '{}'),
      ...(tool.approvalRequired && { humanIntervention: 'required' as const }),
    });
  }
  return Object.fromEntries(map);
}

async function currentProject({ db, row }: LockedTurn, sources: HostSources) {
  if (!sources.projectId || !row.topicId) return;
  const scope = { db, userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const [current] = await db
    .select({ projectId: topics.projectId })
    .from(topics)
    .where(eq(topics.id, row.topicId));
  if (
    !current ||
    (await resolveTurnProjectId(scope, {
      topicProjectId: current.projectId,
      taskId: sources.taskId,
    })) !== sources.projectId
  )
    revoked();
  const project = await new ProjectModel(db, row.userId, scope.workspaceId).findById(
    sources.projectId,
  );
  if (!project) revoked();
  return project.id;
}

// The document is a best-effort mirror. In particular, [] must override
// a stale Plan, while undefined leaves legacy document fallback intact.
export async function currentTodos(turn: LockedTurn) {
  const { db, row } = turn;
  if (turn.state.todoReceiptKey) {
    const last = await readTodoReceipt(db, row, row.id, turn.state.todoReceiptKey);
    if (!last) fenced();
    const result = decode(ReceiptSchema, last.receipt);
    if (
      result.status !== 'completed' ||
      result.actionId !== last.actionId ||
      result.dispatchId !== last.dispatchId ||
      Buffer.from(result.resultDigest).toString('hex') !== sha256(result.resultJson)
    )
      fenced();
    const todos = normalizeTodosState(JSON.parse(result.resultJson)?.state?.todos, '');
    if (!todos) fenced();
    return todos.items;
  }

  // A summarized stretch keeps the state of its todo results.
  const { rows } = await turnHistory(turn);
  const results = rows.flatMap((row) => [...(row.compressedMessages ?? []), row]);
  for (const { error, metadata, plugin, pluginError, pluginState } of results.reverse()) {
    if (error || pluginError || !isTodoMutationCall(plugin?.identifier, plugin?.apiName)) continue;
    const action = (metadata as Record<string, unknown> | null | undefined)?.loopAction;
    // Older rows keep the outcome of the call in the state of the tool.
    const status = isRecord(action) ? action.status : pluginState?.status;
    if (!['completed', 'success', undefined].includes(status as string | undefined)) continue;
    const todos = normalizeTodosState(pluginState?.todos, '');
    if (todos) return todos.items;
  }
}

export async function builtinContext(
  turn: LockedTurn,
  plan: Plan,
  tool: ToolDefinition,
  sources?: HostSources,
  todoCallStreak?: number | null,
) {
  const { row, state } = turn;
  const executionPlan = state.agentShare ? undefined : sources?.executionPlan;
  const directory = sources?.deviceDirectory;
  const device =
    executionPlan?.kind === 'device' || executionPlan?.kind === 'device-wakeable'
      ? executionPlan.deviceId
      : undefined;
  if (sources?.taskId && sources.taskId !== row.taskId) revoked();
  if (device && (!sources?.canUseDevice || (directory && device !== directory.deviceId))) revoked();
  const tools = effectiveManifests(plan.tools);
  return {
    ...(!state.agentShare &&
      todoCallStreak != null && {
        currentTodos: await currentTodos(turn),
        todoCallStreak,
      }),
    activatedSkills:
      !state.agentShare && tool.namespace === SkillsIdentifier && tool.apiName === 'execScript'
        ? await activatedSkills(turn, sources)
        : undefined,
    activeDeviceId: device,
    activeDeviceScope: device
      ? row.workspaceId
        ? ('workspace' as const)
        : ('personal' as const)
      : undefined,
    deviceCapable: executionPlan && isDeviceCapablePlan(executionPlan),
    enabledToolIds: Object.keys(tools),
    executionPlan,
    isSubAgent: !!state.child,
    localSandbox: device && directory?.sandbox === true ? true : undefined,
    localSandboxNetwork:
      device && directory?.sandbox === true ? directory.sandboxNetwork : undefined,
    model: plan.route?.model,
    projectId: !state.agentShare && sources ? await currentProject(turn, sources) : undefined,
    provider: plan.route?.provider,
    rootOperationId: state.child?.parentTurn ?? row.id,
    runSkillIds: state.agentShare ? undefined : sources?.runSkillIds,
    taskId: state.agentShare ? undefined : (row.taskId ?? undefined),
    toolManifestMap: tools,
    workingDirectory: device ? directory?.path : undefined,
  };
}
