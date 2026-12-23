import { create } from '@bufbuild/protobuf';
import { MIN_SUB_AGENT_TIMEOUT_MS } from '@lobechat/builtin-tool-lobe-agent';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { agents } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { MaterialSchema, type Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { DEFAULT_SUB_AGENT_MAX_STEPS } from '../aiAgent/subAgentStepBudget';
import { asAction, lockAction } from './actionState';
import { lockChildApprovals } from './childApprovals';
import { childDeadline } from './childLimits';
import { childLinkSchema, type ChildSource } from './childTypes';
import { changeTool } from './execution/toolRequests';
import { appendCommand } from './inbox';
import { turnHistory } from './loadSpine';
import { version } from './sources';
import { fenced, revoked, type Scope, sha256 } from './state';
import { assertStillAuthorized, lockBranch, readCurrentPlan, readTurn } from './transaction';

/** The model can correct these arguments, so it receives the message. */
export class InvalidChildArguments extends Error {}

const invocation = z.object({
  agentId: z.string().min(1).optional(),
  description: z.string().max(2048).optional(),
  instruction: z.string().min(1),
  inheritMessages: z.boolean().optional(),
  runInBackground: z.boolean().optional(),
  runInClient: z.literal(false).optional(),
  subAgentId: z.string().optional(),
  timeout: z.number().nullish(),
});

export function sameScope(left: Scope, right: Scope) {
  return left.userId === right.userId && (left.workspaceId ?? null) === (right.workspaceId ?? null);
}

/** The host rechecks the immutable proposal and parent under its original lock
 * in child admission. A forged parent id alone cannot exempt a fee or slot. */
export async function childInvocation(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  source: Omit<ChildSource, 'turnId'>,
  lock = false,
) {
  const parent = await readTurn(db, deployment, source.parentTurn, lock);
  const { row, state } = parent;
  if (
    !row.agentId ||
    !row.topicId ||
    state.agentShare ||
    state.child?.virtual ||
    state.stopRequested ||
    state.phase === 'committed' ||
    !state.branchId
  )
    revoked();
  await assertStillAuthorized(parent);
  const action = await lockAction(parent, source.sourceId);
  if (
    action.executor !== 'child' ||
    action.ownerTurn !== row.id ||
    action.dispatchId !== source.dispatchId ||
    action.status !== 'claimed' ||
    !action.dispatchedAt ||
    !action.expiresAt ||
    action.expiresAt <= new Date() ||
    action.deadline.getTime() <= Date.now()
  )
    fenced();
  const proposal = asAction(action).proposal;
  const plan = await readCurrentPlan(parent);
  const tool = plan.tools.find((def) => def.name === proposal?.call?.name);
  if (
    !tool ||
    tool.executor !== 'child' ||
    !proposal?.call ||
    proposal.definitionVersion !== tool.version ||
    proposal.target !== tool.target ||
    !plan.budget
  )
    revoked();
  const args = invocation.parse(JSON.parse(proposal.call.argumentsJson));
  // A model that fills every field sends 0 for the default.
  if (args.timeout && args.timeout > 0 && args.timeout < MIN_SUB_AGENT_TIMEOUT_MS)
    throw new InvalidChildArguments(
      `timeout is in milliseconds and must be at least ${MIN_SUB_AGENT_TIMEOUT_MS} (1 minute); omit it for the 30-minute default.`,
    );
  const target =
    tool.namespace === 'lobe-agent-management' && tool.apiName === 'callAgent'
      ? args.agentId
      : tool.namespace === 'lobe-agent' && tool.apiName === 'callSubAgent'
        ? row.agentId
        : undefined;
  if (!target || (args.inheritMessages && target !== row.agentId)) revoked();
  const depth = plan.budget.depth + 1;
  if (depth > Math.min(8, plan.budget.maxDepth)) revoked();
  const deadlineMs = Math.min(childDeadline(action), Number(plan.budget.deadlineMs));
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs <= Date.now()) fenced();
  await assertCanUseWorkspaceAgent({
    db,
    userId: row.userId,
    workspaceId: row.workspaceId,
    agentId: target,
  });
  const [authorized] = await db
    .select({ id: agents.id, config: agents.agencyConfig })
    .from(agents)
    .where(
      and(
        eq(agents.id, target),
        notTrashed(agents.isDeleted),
        row.workspaceId
          ? eq(agents.workspaceId, row.workspaceId)
          : and(eq(agents.userId, row.userId), isNull(agents.workspaceId)),
      ),
    );
  if (!authorized) revoked();
  const child = childLinkSchema.parse({
    actionId: action.id,
    dispatchId: action.dispatchId,
    parentTurn: row.id,
    depth,
    background: args.runInBackground === true,
    virtual: tool.namespace === 'lobe-agent',
  });
  const override = child.virtual ? authorized.config?.subagent : undefined;
  const selector =
    override?.model && override.provider
      ? {
          model: override.model,
          provider: override.provider,
          chatConfigOverride: override.chatConfig ?? undefined,
        }
      : undefined;
  return {
    parent,
    action,
    child,
    billingAgentId: state.billingAgentId ?? row.agentId,
    target,
    args,
    selector,
    topicId: row.topicId,
    callId: proposal.call.id,
    deadlineMs,
    maxDepth: plan.budget.maxDepth,
    maxRuns: Math.min(DEFAULT_SUB_AGENT_MAX_STEPS, plan.budget.maxRuns),
  };
}

export async function constrainChildPlan(
  plan: Plan,
  link: Awaited<ReturnType<typeof childInvocation>>,
) {
  if (!plan.budget || !plan.versions || plan.budget.parentTurn !== link.parent.row.id) revoked();
  plan.budget.depth = link.child.depth;
  plan.budget.maxDepth = Math.min(link.maxDepth, plan.budget.maxDepth);
  plan.budget.maxRuns = Math.min(link.maxRuns, plan.budget.maxRuns);
  plan.budget.deadlineMs = BigInt(link.deadlineMs);
  // A child's parent must receive one final result. Approval cannot close
  // this child and silently transfer its result to an unrelated successor.
  lockChildApprovals(plan.tools);
  plan.versions.tools = version(plan.tools);
  if (!link.args.inheritMessages) return;
  const { rows } = await turnHistory(link.parent);
  const items = rows
    .filter((item) => item.role === 'assistant' || item.role === 'user')
    .map(({ id, role, content }) => ({ id, role, content }));
  if (!items.length) revoked();
  // Treat same-agent conversation text as sourced content. No tool results,
  // credentials, attachments, reasoning traces or system instructions cross.
  const material = {
    id: 'parent-context',
    kind: 'conversation',
    origin: link.parent.row.id,
    required: true,
    text: JSON.stringify(items),
  };
  plan.materials.push(create(MaterialSchema, { ...material, version: version(material) }));
  plan.versions.instructions = version(plan.materials);
}

export async function bindChild(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  source: Omit<ChildSource, 'turnId'>,
  owner: Scope,
  agentId: string,
  prompt: string,
) {
  // The child joins the topic of its parent, which every writer locks first.
  await lockBranch(db, source.parentTurn);
  const link = await childInvocation(db, deployment, source, true);
  const { parent, action, child } = link;
  if (!sameScope(parent.row, owner) || link.target !== agentId || link.args.instruction !== prompt)
    revoked();
  if (child.background && action.waitInTurn) {
    const started = await changeTool(
      db,
      action.id,
      { waitInTurn: false, version: action.version + 1 },
      parent.row.id,
    );
    const command = create(CommandSchema, {
      action: asAction(started),
      commandId: 'child-running:' + action.dispatchId,
      kind: 'decision',
    });
    await appendCommand(parent, command, sha256(command.commandId));
  }
  return link;
}
