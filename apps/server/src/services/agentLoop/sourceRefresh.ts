import { clone } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { type Plan, PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { expireAction } from './actions';
import { lockChildApprovals } from './childApprovals';
import { directoryFeature } from './deviceDirectory';
import { deviceSkill, skillDeviceFeature } from './deviceSkill';
import { listTurnTools } from './execution/toolRequests';
import { instructionVersion } from './frozenContext';
import type { HistorySnapshot } from './historySnapshot';
import { storePlan, switchRoute, unappliedSwitch } from './plan';
import { reproject } from './rebuild';
import { bindToolGrants, PlanChanged, policyVersion, recordPlanChange, version } from './sources';
import { decode, type LockedTurn, revoked } from './state';
import type { Activation } from './toolActivation';
import { notices } from './toolNotices';
import { readPlanBundle } from './transaction';
import { workspaceDeviceFeature } from './workspaceDevice';

async function expireChangedGrants(turn: LockedTurn, plan: Plan) {
  const pending = (await listTurnTools(turn.db, turn.row.id)).filter(
    (row) => ['approved', 'expired', 'pending'].includes(row.status) && !row.dispatchedAt,
  );
  const stale = pending.flatMap((row) => {
    const proposal = decode(ProposalSchema, row.proposal);
    return plan.tools.some(
      (tool) =>
        tool.name === proposal.call?.name &&
        tool.target === proposal.target &&
        tool.version === proposal.definitionVersion,
    )
      ? []
      : [row.id];
  });
  if (stale.length) await expireAction(turn, stale, { mode: 'all', notice: notices.changed });
}

export async function refreshPlan(
  turn: LockedTurn,
  deployment: LoopDeployment,
  activation?: Activation,
  bundle?: Awaited<ReturnType<typeof readPlanBundle>>,
  compacted?: Omit<HistorySnapshot, 'messages'>,
) {
  let current = bundle ?? (await readPlanBundle(turn));
  const requested = !activation && unappliedSwitch(turn, current.plan);
  if (requested) {
    await switchRoute(turn, current.plan, requested.model, requested.provider);
    current = await readPlanBundle(turn);
  }
  const { plan: previous, sources, snapshot, changed, clock, unread } = current;
  if (activation && changed) revoked();
  if ((!changed && !activation && !compacted) || !sources) return previous;
  // A running delegate owns a frozen lease. Never reinterpret it as an LLM
  // plan or replace its arguments after the device has begun work.
  if (previous.delegatedCall) return previous;
  const { db, row, state } = turn;
  if (!state.branchId || !previous.versions || !previous.route) revoked();
  const { deviceDirectory, documentReads, contextJson, history, materials, ...projected } =
    await reproject(turn, deployment, previous, sources, activation, !changed, compacted);
  if (activation && !activation.changed) return previous;
  const tools = unread ? previous.tools : projected.tools;
  sources.deviceDirectory = deviceDirectory;
  if (history) sources.documentReads = documentReads;
  if (!unread) bindToolGrants(tools, clock);
  if (turn.state.child) lockChildApprovals(tools);
  const inherited = previous.materials.find((item) => item.id === 'parent-context');
  if (turn.state.child && inherited && !activation) materials.push(inherited);
  const plan = clone(PlanSchema, previous);
  plan.tools = tools;
  plan.materials = materials;
  plan.contextJson = contextJson;
  const features = previous.features.filter(
    (f) =>
      ![
        'tools.v1',
        'actions.v1',
        'device.v1',
        'child.v1',
        'code.v1',
        'mcp.device.v1',
        skillDeviceFeature,
        workspaceDeviceFeature,
        directoryFeature,
      ].includes(f),
  );
  if (tools.length) features.push('actions.v1', 'tools.v1');
  if (tools.some((tool) => tool.executor === 'device')) features.push('device.v1');
  if (tools.some((tool) => !!tool.deviceOwnerId)) features.push(workspaceDeviceFeature);
  if (deviceDirectory) features.push(directoryFeature);
  if (tools.some(deviceSkill)) features.push(skillDeviceFeature);
  if (tools.some((tool) => tool.executor === 'child')) features.push('child.v1');
  if (tools.some((tool) => tool.executor === 'code')) features.push('code.v1');
  if (tools.some((tool) => tool.scopes[2] === 'mcp.device.v1')) features.push('mcp.device.v1');
  plan.features = features;
  plan.versions = {
    ...previous.versions,
    tools: version(tools),
    instructions: instructionVersion(materials, contextJson),
    policy: policyVersion(snapshot, sources.documentReads),
    capabilities: version([features, previous.route.capabilities]),
  };
  sources.projectedModel = [previous.route.provider, previous.route.model];
  sources.snapshot = snapshot;
  // Close the affected calls first. If this attempt is interrupted, the plan is
  // still outdated and the next refresh finishes closing them.
  await expireChangedGrants(turn, plan);
  await recordPlanChange(db, row.id, plan, sources, state.acceptedSeq, previous);
  turn.history = await storePlan(
    db,
    row.id,
    state.branchId,
    plan,
    undefined,
    sources,
    undefined,
    history,
  );
  return plan;
}

/** The plan a tool call is checked against. A setting can change while the
 * model is answering. That must not end the turn, so apply the change here. The
 * worker learns the new versions with its next request. */
export async function refreshedPlan(turn: LockedTurn) {
  const bundle = await readPlanBundle(turn);
  if (!bundle.changed) return { ...bundle, previous: undefined };
  // A delegate owns the inputs it was started with.
  if (turn.state.external || bundle.plan.delegatedCall || !turn.deployment) throw new PlanChanged();
  const previous = bundle.plan;
  await refreshPlan(turn, turn.deployment, undefined, bundle);
  const current = await readPlanBundle(turn);
  // Another change arrived meanwhile. The caller can repeat the request.
  if (current.changed) throw new ConnectError('PLAN_CHANGED', Code.Aborted);
  return { ...current, previous };
}
