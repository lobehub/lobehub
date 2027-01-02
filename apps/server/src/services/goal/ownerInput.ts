import { TRPCError } from '@trpc/server';

import { GoalNoteModel } from '@/database/models/goalNote';
import { GoalRepository } from '@/database/repositories/goal';
import type { LobeChatDatabase } from '@/database/type';

import { withdrawQuestion } from './manager/question';
import { scheduleGoalAdvance } from './scheduler';
import { GoalWaitService } from './wait';

/**
 * What happens to something a person wrote to a Goal:
 * - `woken`: the Goal was waiting, and a planning turn starts now to read it.
 * - `queued`: work or planning is under way; the next planning turn reads it.
 * - `stopped`: the Goal is paused; it is read once the Goal is resumed.
 */
export type GoalOwnerInputDelivery = 'queued' | 'stopped' | 'woken';

/** A person changing course while a Goal runs or waits, without restarting it. */
export class GoalOwnerInputService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  note = async (goalId: string, content: string): Promise<GoalOwnerInputDelivery> => {
    const delivery = await this.db.transaction(async (db) => {
      const goal = await new GoalRepository(db, this.userId, this.workspaceId).lockById(goalId);
      if (!goal) throw new TRPCError({ code: 'NOT_FOUND', message: 'Goal not found' });
      if (goal.archivedAt || ['achieved', 'canceled', 'failed'].includes(goal.status))
        throw new TRPCError({ code: 'CONFLICT', message: 'This goal has ended' });
      if (!goal.config?.manager)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This goal has no main Agent to read a note; comment on its task instead',
        });
      await new GoalNoteModel(db, this.userId, this.workspaceId).create(goalId, content);
      return this.interrupt(db, goalId, 'The owner wrote to this Goal; read the new feedback');
    });
    if (delivery === 'woken') await this.advance(goalId);
    return delivery;
  };

  /** The requirement text is already saved; a Goal that is waiting has to reconsider it. */
  requirementChanged = async (goalId: string): Promise<void> => {
    const delivery = await this.db.transaction((db) =>
      this.interrupt(db, goalId, 'The owner changed the requirement of this Goal'),
    );
    if (delivery === 'woken') await this.advance(goalId);
  };

  private interrupt = async (
    db: LobeChatDatabase,
    goalId: string,
    summary: string,
  ): Promise<GoalOwnerInputDelivery> => {
    const goal = await new GoalRepository(db, this.userId, this.workspaceId).lockById(goalId);
    if (!goal || goal.status === 'paused') return 'stopped';
    // Writing something else is an answer too: the question it replaces would
    // otherwise keep the Goal parked with the person's words unread behind it.
    const withdrawn = await withdrawQuestion(
      { db, userId: this.userId, workspaceId: this.workspaceId },
      db,
      goal,
      (question) => `${summary}. It came instead of an answer to "${question}"`,
    );
    if (withdrawn) return 'woken';
    const woken = await new GoalWaitService(db, this.userId, this.workspaceId).wakeForOwner(
      db,
      goal,
      summary,
    );
    return woken ? 'woken' : 'queued';
  };

  private advance = (goalId: string) =>
    scheduleGoalAdvance({
      goalId,
      trigger: 'wake',
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
}
