import { and, asc, eq } from 'drizzle-orm';

import { goals } from '../schemas/goal';
import { goalEvents } from '../schemas/goalGraph';
import type { LobeChatDatabase } from '../type';
import { announceGoalChange } from '../utils/goalChanges';
import { buildWorkspaceWhere } from '../utils/workspace';

export interface GoalNote {
  authorUserId: string | null;
  content: string;
  createdAt: Date;
  id: string;
}

/**
 * What people wrote to a Goal as a whole, for its main Agent to read.
 *
 * A note is one append-only row of the Goal's audit trail: it shows on the
 * timeline where it was said, and a concurrent policy edit cannot drop it the
 * way it could drop a list kept in the Goal's config.
 */
export class GoalNoteModel {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  private ownership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, goals);

  create = async (goalId: string, content: string): Promise<GoalNote | undefined> => {
    const [goal] = await this.db
      .select({ id: goals.id })
      .from(goals)
      .where(and(eq(goals.id, goalId), this.ownership()))
      .limit(1);
    if (!goal) return undefined;
    const [event] = await this.db
      .insert(goalEvents)
      .values({
        actorId: this.userId,
        actorType: 'user',
        entityId: goalId,
        entityType: 'note',
        eventType: 'created',
        goalId,
        reason: content,
      })
      .returning();
    announceGoalChange(goalId);
    return { authorUserId: event.actorId, content, createdAt: event.createdAt, id: event.id };
  };

  /** Every note of the Goal, oldest first. */
  list = async (goalId: string): Promise<GoalNote[]> => {
    const rows = await this.db
      .select({
        authorUserId: goalEvents.actorId,
        content: goalEvents.reason,
        createdAt: goalEvents.createdAt,
        id: goalEvents.id,
      })
      .from(goalEvents)
      .innerJoin(goals, eq(goals.id, goalEvents.goalId))
      .where(
        and(eq(goalEvents.goalId, goalId), eq(goalEvents.entityType, 'note'), this.ownership()),
      )
      .orderBy(asc(goalEvents.createdAt), asc(goalEvents.id));
    return rows.map((row) => ({ ...row, content: row.content ?? '' }));
  };
}
