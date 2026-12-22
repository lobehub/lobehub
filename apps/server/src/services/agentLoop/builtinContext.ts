import { extractActivatedSkillsFromMessages } from '@lobechat/agent-runtime';
import { SkillsIdentifier } from '@lobechat/builtin-tool-skills';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { isDeviceCapablePlan, type StepActivatedSkill } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { type BuiltinEvidence, builtinEvidence } from '@/database/models/agentTurn/toolRequests';
import { ProjectModel } from '@/database/models/project';
import { topics } from '@/database/schemas';
import type { Plan, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { resolveTurnProjectId } from '../aiAgent/pipeline/topicProject';
import type { ToolExecutionResult } from '../toolExecution/types';
import type { PlanTurn } from './plan';
import type { HostSources } from './sources';
import { type LockedTurn, revoked } from './state';

function skillRef(skill?: Record<string, unknown> | StepActivatedSkill) {
  if (typeof skill?.name !== 'string' || !skill.name.trim()) return;
  return { name: skill.name, ...(typeof skill.id === 'string' && skill.id && { id: skill.id }) };
}

export function historicalSkills(turn: PlanTurn, userId: string, workspace: boolean) {
  const selected = turn.priorMessages?.filter(
    (m) => !workspace || ('userId' in m && m.userId === userId),
  );
  if (!selected?.length) return;
  return extractActivatedSkillsFromMessages(selected)?.flatMap((s) => skillRef(s) ?? []);
}

export function collectBuiltinEvidence(
  tool: ToolDefinition,
  callId: string,
  runNo: number,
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
        runNo,
        intent: result.workRegistration,
      }
    : undefined;
  if (activation || work) return { activation, work };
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

export async function builtinContext(
  turn: LockedTurn,
  plan: Plan,
  tool: ToolDefinition,
  sources?: HostSources,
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
    runSkillIds: state.agentShare ? undefined : sources?.selectedSkillIds,
    taskId: state.agentShare ? undefined : (row.taskId ?? undefined),
    toolManifestMap: tools,
    workingDirectory: device ? directory?.path : undefined,
  };
}
