import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { McpAppResult } from '@/libs/mcp/catalog';

import type { StoredAction } from '../actionState';
import { putInteraction } from '../execution/interactions';
import { listTurnTools } from '../execution/toolRequests';
import { type LockedTurn, sha256 } from '../state';
import { open, seal } from './privateState';

export const appBinding = 'mcp-app-view/v1';
const appSchema = z
  .object({
    content: z.array(z.unknown()),
    structuredContent: z.unknown().optional(),
    _meta: z.unknown().optional(),
    mcpApp: z
      .object({
        resourceUri: z.string().startsWith('ui://').max(4096),
        server: z.string().regex(/^[a-f0-9]{64}$/),
        preferredModelDisplayMode: z.enum(['inline', 'fullscreen']).optional(),
      })
      .strict(),
  })
  .strict();

type Identity = Pick<StoredAction, 'id' | 'originTurn' | 'dispatchId' | 'proposal'>;
function binding({ row }: LockedTurn, action: Identity) {
  return (
    appBinding +
    ':' +
    sha256(
      JSON.stringify([
        action.id,
        action.originTurn,
        action.dispatchId,
        action.proposal,
        row.userId,
        row.workspaceId,
        row.agentId,
        row.topicId,
        row.threadId,
      ]),
    )
  );
}

/** A closed session may retain an encrypted view, never a runnable handle.
 * Its binding is different from every device redemption and MCP continuation.
 * An unavailable key or oversized view leaves the ordinary tool result intact. */
export async function retainApp(turn: LockedTurn, action: StoredAction, result: McpAppResult) {
  if (
    action.executor !== 'mcp' ||
    turn.state.agentShare ||
    turn.state.external ||
    turn.state.stopRequested
  )
    return;
  const deployment = turn.state.deploymentId;
  let checkpoint: string;
  try {
    checkpoint = await seal(deployment, binding(turn, action), 1, appSchema.parse(result));
  } catch {
    return;
  }
  const view = { binding: appBinding, checkpoint, phase: 'closed' as const, nextDue: null };
  await putInteraction(
    turn.db,
    {
      ...view,
      actionId: action.id,
      deploymentId: deployment,
      kind: 'mcp',
      round: 0,
      version: 1,
      deadline: action.deadline,
      responseDigests: {},
    },
    'app',
  );
}

export async function readApp(turn: LockedTurn, action: Identity, value: string) {
  return appSchema.parse(await open(turn.state.deploymentId, binding(turn, action), 1, value));
}

export async function toolAppIds({ db, row }: LockedTurn) {
  const { readSession } = await import('../execution/interactions');
  const { executionDeployment } = await import('../execution');
  const ids = new Set<string>();
  for (const action of await listTurnTools(db, row.id)) {
    if (action.executor !== 'mcp' || action.status !== 'completed') continue;
    const session = await readSession(
      db,
      row.id,
      action.id,
      executionDeployment(db).LOOP_DEPLOYMENT_ID,
    );
    if (session?.phase === 'closed' && session.binding === appBinding) ids.add(action.id);
  }
  return ids;
}
