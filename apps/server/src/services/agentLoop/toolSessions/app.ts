import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { agentLoopActions as actions, agentLoopToolSessions as sessions } from '@/database/schemas';
import type { McpAppResult } from '@/libs/mcp/catalog';

import type { StoredAction } from '../actionState';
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
  await turn.db
    .insert(sessions)
    .values({
      ...view,
      actionId: action.id,
      deploymentId: deployment,
      kind: 'mcp',
      round: 0,
      version: 1,
      deadline: action.deadline,
      responseDigests: {},
    })
    .onConflictDoUpdate({
      target: sessions.actionId,
      set: { ...view, updatedAt: new Date() },
      setWhere: and(
        eq(sessions.kind, 'mcp'),
        eq(sessions.phase, 'closed'),
        eq(sessions.deploymentId, deployment),
      ),
    });
}

export async function readApp(turn: LockedTurn, action: Identity, value: string) {
  return appSchema.parse(await open(turn.state.deploymentId, binding(turn, action), 1, value));
}

export const hasApp = () => sql<boolean>`EXISTS(
  SELECT 1 FROM ${sessions} WHERE ${sessions.actionId}=${actions.id}
    AND ${sessions.binding}=${appBinding} AND ${sessions.phase}='closed'
)`;

export async function toolAppIds({ db, row }: LockedTurn) {
  const views = await db
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        eq(actions.ownerTurn, row.id),
        eq(actions.executor, 'mcp'),
        eq(actions.status, 'completed'),
        hasApp(),
      ),
    );
  return new Set(views.map((view) => view.id));
}
