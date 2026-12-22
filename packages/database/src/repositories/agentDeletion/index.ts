import { TRPCError } from '@trpc/server';
import { and, asc, eq, inArray } from 'drizzle-orm';

import { RESERVED_AGENT_SLUGS } from '../../models/agent/constants';
import { type AgentModelContext, createAgentModelContext } from '../../models/agent/context';
import { detachFromSurvivingTopics } from '../../models/agent/delete';
import { AGENT_COPY_IN_PROGRESS, AgentCopyJobModel } from '../../models/agentCopyJob';
import { AGENT_TRANSFER_IN_PROGRESS, AgentTransferJobModel } from '../../models/agentTransferJob';
import type { FileItem } from '../../schemas';
import { agents, agentsToSessions, sessions } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { loopDeleteFilter, prepareLoopDeletion } from '../../utils/loopDeletion';
import {
  type AgentStorageReleaseOptions,
  AgentStorageReleaseRepository,
} from '../agentStorageRelease';

/**
 * Delete an agent and its associated session.
 * This will cascade delete messages, topics, etc. through the session deletion,
 * releasing the storage only the agent held (see {@link AgentStorageReleaseRepository}).
 */
const deleteAgent = async (
  ctx: AgentModelContext,
  agentId: string,
  options: Pick<AgentStorageReleaseOptions, 'removeGlobalFile'> = {},
): Promise<{ releasedFiles: FileItem[] }> => {
  return ctx.db.transaction(async (trx) => {
    // Lock the agent row BEFORE consulting the pending-copy guard — same
    // lock-then-guard order as transferAgents. A concurrent copy enqueue
    // locks the same source rows, so the guard here cannot run in the window
    // where the enqueue's job row exists but is not yet committed.
    const [locked] = await trx
      .select({ id: agents.id, slug: agents.slug })
      .from(agents)
      .where(and(eq(agents.id, agentId), ctx.ownership()))
      .for('update');

    if (!locked) return { releasedFiles: [] };

    // Builtins (the inbox, the agent builders) are provisioned per user and
    // carry `virtual` exactly like a group's own members. Deleting one takes
    // its linked session and every conversation with it, and nothing can
    // recreate them — refuse here, the same way `addAgentsToGroup` refuses to
    // seat one. This only guards callers of `AgentModel.delete` /
    // `AgentDeletionRepository.deleteAgent`; paths that
    // delete `agents` rows directly (e.g. the OpenAPI `migrateSessionTo`
    // delete) bypass it.
    if (locked.slug && RESERVED_AGENT_SLUGS.has(locked.slug)) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'A builtin agent cannot be deleted',
      });
    }

    // The junction records every agent an unfinished job still maps, a
    // copy's TARGET included — and a group copy's drain writes those ids into
    // `messages.agent_id`. Deleting one leaves the queue rows behind, so the
    // drain hits a missing-agent FK and retries forever, stranding the copied
    // conversations as pending. Distinct from the source guard below: a copy
    // registers only its target here.
    if (await AgentTransferJobModel.hasPendingJobForAgents(trx, [agentId])) {
      throw new Error(AGENT_TRANSFER_IN_PROGRESS);
    }

    // Not covered above: a group transfer that left this agent behind and
    // took a clone does NOT register it as a covered agent (it never moved).
    // But its id is still the live value of `messages.agent_id` on every
    // topic the drain has not reached yet, and that column cascades — so
    // deleting it now would destroy the moved group history the remap is
    // partway through rescuing.
    if (await AgentTransferJobModel.hasPendingRemapForSourceAgents(trx, [agentId])) {
      throw new Error(AGENT_TRANSFER_IN_PROGRESS);
    }

    // A pending copy job still reads this agent's topics — deleting it would
    // cascade them away and the copy would silently complete with empty
    // conversations. Surface the in-progress state instead.
    if (await AgentCopyJobModel.hasPendingCopyJobForSourceAgents(trx, [agentId])) {
      throw new Error(AGENT_COPY_IN_PROGRESS);
    }

    // 1. Get associated session IDs
    const links = await trx
      .select({ sessionId: agentsToSessions.sessionId })
      .from(agentsToSessions)
      .where(and(eq(agentsToSessions.agentId, agentId), ctx.agentsToSessionsOwnership()));

    const sessionIds = links.map((link) => link.sessionId);
    const db = trx as unknown as LobeChatDatabase;

    const { releasedFiles } = await new AgentStorageReleaseRepository(
      db,
      ctx.userId,
      ctx.workspaceId,
    ).deleteAgents(
      [agentId],
      async () => {
        // 2. Delete links in agentsToSessions
        await trx
          .delete(agentsToSessions)
          .where(and(eq(agentsToSessions.agentId, agentId), ctx.agentsToSessionsOwnership()));

        // 3. Delete associated sessions (this will cascade delete messages, topics, etc.)
        if (sessionIds.length > 0) {
          const filter = await loopDeleteFilter(
            trx,
            sessions,
            and(inArray(sessions.id, sessionIds), ctx.sessionsOwnership()),
          );
          await trx.delete(sessions).where(filter);
        }

        // 4. Delete the agent itself, keeping what sits in topics that outlive it
        await detachFromSurvivingTopics({ db }, [agentId]);
        await prepareLoopDeletion(trx, { agentIds: [agentId] });
        await trx.delete(agents).where(and(eq(agents.id, agentId), ctx.ownership()));
      },
      { ...options, extraScope: { sessionIds } },
    );

    return { releasedFiles };
  });
};

/**
 * Delete agents that have no sessions of their own (virtual agents such as an
 * eval run's case agents), releasing the storage only they held.
 */
const batchDelete = async (
  ctx: AgentModelContext,
  agentIds: string[],
  options: Pick<AgentStorageReleaseOptions, 'removeGlobalFile'> = {},
): Promise<{ releasedFiles: FileItem[] }> => {
  if (agentIds.length === 0) return { releasedFiles: [] };

  return ctx.db.transaction(async (trx) => {
    const owned = await trx
      .select({ id: agents.id })
      .from(agents)
      .where(and(ctx.ownership(), inArray(agents.id, agentIds)))
      .orderBy(asc(agents.id))
      .for('update');
    const ownedIds = owned.map((row) => row.id);
    if (ownedIds.length === 0) return { releasedFiles: [] };

    const { releasedFiles } = await new AgentStorageReleaseRepository(
      trx as unknown as LobeChatDatabase,
      ctx.userId,
      ctx.workspaceId,
    ).deleteAgents(
      ownedIds,
      async () => {
        await prepareLoopDeletion(trx, { agentIds: ownedIds });
        return trx.delete(agents).where(and(ctx.ownership(), inArray(agents.id, ownedIds)));
      },
      options,
    );

    return { releasedFiles };
  });
};

/**
 * Agent deletion as one unit of work: the agent row, its session links,
 * the legacy session shells (which cascade their messages and topics) and the
 * storage only the agent held go in one transaction, under the agent row lock
 * and the pending-job guards. Sessions and files are their own aggregates, so
 * the flow lives here rather than in `AgentModel`; `AgentModel.delete` and
 * `AgentModel.batchDelete` forward to it. Callers remove `releasedFiles`'
 * stored objects after the transaction commits.
 */
export class AgentDeletionRepository {
  private readonly ctx: AgentModelContext;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.ctx = createAgentModelContext({ db, userId, workspaceId });
  }

  /** See {@link deleteAgent}. */
  deleteAgent = (agentId: string, options?: Pick<AgentStorageReleaseOptions, 'removeGlobalFile'>) =>
    deleteAgent(this.ctx, agentId, options);

  /** See {@link batchDelete}. */
  batchDelete = (
    agentIds: string[],
    options?: Pick<AgentStorageReleaseOptions, 'removeGlobalFile'>,
  ) => batchDelete(this.ctx, agentIds, options);
}
