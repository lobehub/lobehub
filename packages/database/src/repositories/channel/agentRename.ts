import { CHANNEL_LIMITS } from '@lobechat/types';
import { and, asc, eq, inArray, or } from 'drizzle-orm';

import { agents, channelMembers, channels } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { resolveAgentLabel } from '../../utils/inboxAgent';

/** PostgreSQL `deadlock_detected`: the victim's transaction was rolled back. */
const DEADLOCK_DETECTED = '40P01';
const FOLLOW_ATTEMPTS = 3;

/** The SQLSTATE of a driver error, which Drizzle may wrap in `cause`. */
const postgresErrorCode = (error: unknown): string | undefined => {
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const code = (current as Record<string, unknown>).code;
    if (typeof code === 'string') return code;
    current = (current as { cause?: unknown }).cause;
  }
};

export interface AgentLabelFields {
  name?: string | null;
  slug?: string | null;
  title?: string | null;
}

/** The label a Channel stores for an Agent when it opens a direct conversation or adds it. */
const channelAgentLabel = (agent: AgentLabelFields) => resolveAgentLabel(agent, 'Agent');

const titleOf = (label: string) => label.slice(0, CHANNEL_LIMITS.titleLength);

const follow = (db: LobeChatDatabase, agentId: string, previous: AgentLabelFields) =>
  db.transaction(async (tx) => {
    // Channel writes lock the Channel before the Agent (adding a member holds the Agent
    // `for share` under the Channel lock), so take the Channels first, in id order.
    const memberOf = tx
      .select({ id: channelMembers.channelId })
      .from(channelMembers)
      .where(and(eq(channelMembers.agentId, agentId), eq(channelMembers.actorType, 'agent')));
    await tx
      .select({ id: channels.id })
      .from(channels)
      .where(or(eq(channels.agentId, agentId), inArray(channels.id, memberOf)))
      .orderBy(asc(channels.id))
      .for('update');

    // Read the label the Agent has now, not the one this rename wrote: a rename still in flight
    // holds the row, so this waits for it and sees the latest committed label.
    const [current] = await tx
      .select({ name: agents.name, slug: agents.slug, title: agents.title })
      .from(agents)
      .where(eq(agents.id, agentId))
      .for('share');
    if (!current) return;

    const before = channelAgentLabel(previous);
    const next = channelAgentLabel(current);
    if (before === next) return;

    await tx
      .update(channels)
      .set({ title: titleOf(next) })
      .where(and(eq(channels.agentId, agentId), eq(channels.title, titleOf(before))));
    await tx
      .update(channelMembers)
      .set({ name: next })
      .where(
        and(
          eq(channelMembers.agentId, agentId),
          eq(channelMembers.actorType, 'agent'),
          eq(channelMembers.name, before),
        ),
      );
  });

/**
 * Carries an Agent's rename into the Channels that still show its old name, after the rename has
 * been committed. A direct conversation's title and an Agent member's label are copied from the
 * Agent when created, so without this they keep the name it had then. Only copies that still equal
 * `previous` follow: one a member renamed in the Channel stays as they set it.
 *
 * Copies move to the label the Agent has when this runs, not to the one a given rename wrote, so
 * overlapping renames end on the name the Agent keeps whichever finishes last. Deleting the Agent
 * locks it first and reaches its Channels through the cascade, the opposite order to this; a run
 * that loses that deadlock reruns, and finds no Agent once it is gone.
 */
export const followAgentRename = async (
  db: LobeChatDatabase,
  agentId: string,
  previous: AgentLabelFields,
) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await follow(db, agentId, previous);
    } catch (error) {
      if (postgresErrorCode(error) !== DEADLOCK_DETECTED || attempt === FOLLOW_ATTEMPTS)
        throw error;
    }
  }
};
