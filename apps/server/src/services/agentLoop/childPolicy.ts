import { create } from '@bufbuild/protobuf';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { changeTool } from '@/database/models/agentTurn/toolRequests';
import { agents } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  MaterialSchema,
  type Plan,
  type ToolDefinition,
} from '@/server/modules/AgentLoop/proto/plan_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { DEFAULT_SUB_AGENT_MAX_STEPS } from '../aiAgent/subAgentStepBudget';
import { asAction, lockAction } from './actionState';
import { childLinkSchema, type ChildSource } from './childTypes';
import { loadSpine } from './history';
import { appendCommand } from './inbox';
import { version } from './sources';
import { fenced, revoked, type Scope, sha256 } from './state';
import { assertStillAuthorized, readCurrentPlan, readTurn } from './transaction';

const invocation = z.object({
  agentId: z.string().min(1).optional(),
  description: z.string().max(2048).optional(),
  instruction: z.string().min(1),
  inheritMessages: z.boolean().optional(),
  runInBackground: z.boolean().optional(),
  runInClient: z.literal(false).optional(),
  subAgentId: z.string().optional(),
  timeout: z.number().int().min(60_000).optional(),
});

export function sameScope(left: Scope, right: Scope) {
  return left.userId === right.userId && (left.workspaceId ?? null) === (right.workspaceId ?? null);
}

/** The host rechecks the immutable proposal and parent under its original lock
 * in child admission. A forged parent id alone cannot exempt a fee or slot. */
export async function childInvocation(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  source: ChildSource,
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
  const target =
    tool.namespace === 'lobe-agent-management' && tool.apiName === 'callAgent'
      ? args.agentId
      : tool.namespace === 'lobe-agent' && tool.apiName === 'callSubAgent'
        ? row.agentId
        : undefined;
  if (!target || (args.inheritMessages && target !== row.agentId)) revoked();
  const depth = plan.budget.depth + 1;
  if (depth > Math.min(8, plan.budget.maxDepth)) revoked();
  const deadlineMs = Math.min(
    action.expiresAt.getTime(),
    action.deadline.getTime(),
    Number(plan.budget.deadlineMs),
    action.dispatchedAt.getTime() + (args.timeout ?? 1_800_000),
  );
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

export function lockChildApprovals(tools: ToolDefinition[]) {
  for (const tool of tools) {
    if (tool.approvalRequired && !tool.waitInTurn) {
      tool.waitInTurn = true;
      tool.version = version([tool.version, 'child-wait']);
    }
  }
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
  const spine = await loadSpine(link.parent);
  const items = spine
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
  source: ChildSource,
  owner: Scope,
  agentId: string,
  prompt: string,
) {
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
      kind: 'receipt',
    });
    await appendCommand(parent, command, sha256(command.commandId));
  }
  return link;
}
