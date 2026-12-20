import { and, eq, sql } from 'drizzle-orm';

import { agentLoopActions, agentLoopReceipts } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type Proposal,
  ProposalSchema,
  ReceiptSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { StoredAction } from './actionState';
import { decode, fenced, invalid } from './state';

/** Dependency names are local to one model response. A provider can reuse a
 * call ID in a later response. It cannot refer to itself or another branch. */
export function validateGroup(proposals: Proposal[]) {
  const calls = new Set<string>(),
    actions = new Set<string>(),
    dispatches = new Set<string>();
  const first = proposals[0];
  if (!first) invalid();
  for (const p of proposals) {
    if (
      !p.call?.id ||
      p.attemptId !== first.attemptId ||
      p.runNo !== first.runNo ||
      calls.has(p.call.id) ||
      actions.has(p.actionId) ||
      dispatches.has(p.dispatchId)
    )
      invalid();
    const parents = p.call.dependsOn;
    if (new Set(parents).size !== parents.length || parents.some((id) => !calls.has(id))) invalid();
    calls.add(p.call.id);
    actions.add(p.actionId);
    dispatches.add(p.dispatchId);
  }
}

export function requireReceipts(
  proposal: Proposal,
  rows: Array<{ proposal: string; receipt: string | null; status: string }>,
) {
  const needed = new Set(proposal.call?.dependsOn);
  for (const row of rows) {
    if (row.status !== 'completed' || !row.receipt) continue;
    const parent = decode(ProposalSchema, row.proposal);
    if (
      !parent.call ||
      parent.attemptId !== proposal.attemptId ||
      parent.runNo !== proposal.runNo ||
      !needed.has(parent.call.id)
    )
      continue;
    const receipt = decode(ReceiptSchema, row.receipt);
    if (
      receipt.actionId !== parent.actionId ||
      receipt.dispatchId !== parent.dispatchId ||
      receipt.status !== 'completed'
    )
      fenced();
    needed.delete(parent.call.id);
  }
  if (needed.size) fenced();
}

// Ordering is different from a success dependency. A declined predecessor
// releases its place. An outstanding or indeterminate write must not be passed.
function resource(tool: ToolDefinition, proposal: Proposal) {
  const args = JSON.parse(proposal.call!.argumentsJson);
  const value = Object.hasOwn(args, tool.serializeBy) ? args[tool.serializeBy] : undefined;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function orderedAfter(
  current: ToolDefinition,
  proposal: Proposal,
  other: ToolDefinition,
  earlier: Proposal,
) {
  if (
    !proposal.call ||
    !earlier.call ||
    proposal.attemptId !== earlier.attemptId ||
    proposal.runNo !== earlier.runNo ||
    proposal.originTurn !== earlier.originTurn ||
    proposal.call.index <= earlier.call.index
  )
    return false;
  // Same lane as legacy planBatchLanes: all ordered APIs, including todo mutations.
  if (current.ordered && other.ordered) return true;
  if (current.namespace !== other.namespace || proposal.target !== earlier.target) return false;
  if (!current.serializeBy || !other.serializeBy) return false;
  const a = resource(current, proposal),
    b = resource(other, earlier);
  return !a || !b || a === b;
}

// The same check protects a browser grant and a worker grant. A successful
// placeholder in conversation history is never proof of a dependency.
export async function checkParents(
  db: LobeChatDatabase,
  stored: StoredAction,
  proposal: Proposal,
  definition: ToolDefinition,
  tools: ToolDefinition[],
) {
  const dependencies = proposal.call?.dependsOn.length;
  const serial = definition.ordered || definition.serializeBy;
  if (!dependencies && !serial) return;
  const rows = await db
    .select({
      status: agentLoopActions.status,
      proposal: agentLoopActions.proposal,
      receipt: dependencies ? agentLoopReceipts.receipt : sql<null>`null`,
    })
    .from(agentLoopActions)
    .leftJoin(agentLoopReceipts, eq(agentLoopReceipts.actionId, agentLoopActions.id))
    .where(
      and(
        eq(agentLoopActions.originTurn, stored.originTurn),
        eq(agentLoopActions.registrationId, stored.registrationId),
      ),
    );
  if (dependencies) requireReceipts(proposal, rows);
  if (!serial) return;
  for (const row of rows) {
    if (!['pending', 'approved', 'claimed', 'unknown'].includes(row.status)) continue;
    const earlier = decode(ProposalSchema, row.proposal);
    if (!earlier.call || earlier.call.index >= proposal.call!.index) continue;
    const other = tools.find((tool) => tool.name === earlier.call?.name);
    if (
      !other ||
      other.version !== earlier.definitionVersion ||
      orderedAfter(definition, proposal, other, earlier)
    )
      fenced();
  }
}
