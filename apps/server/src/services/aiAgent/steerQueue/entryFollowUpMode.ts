import type { FollowUpBehavior } from '@lobechat/types';
import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';
import type { SteerQueueEntry, SteerQueueScope } from '@/server/services/redis/steerQueue';

import { readFollowUpMode } from './followUpMode';

const log = debug('lobe-server:steer-queue:mode');

/**
 * A follow-up's own Follow-up behavior: the one it was sent with
 * (Cmd/Ctrl+Enter sends with the opposite of the setting), or `setting` when
 * it carries none and the owner's setting decides.
 */
export type EntryFollowUpMode = FollowUpBehavior | 'setting';

export const entryFollowUpMode = (entry: { followUpMode?: FollowUpBehavior }): EntryFollowUpMode =>
  entry.followUpMode ?? 'setting';

/**
 * Resolves follow-ups' behavior, reading the owner's setting at most once and
 * only when one carries none.
 */
export const createFollowUpModeResolver = (db: LobeChatDatabase, userId: string) => {
  let setting: Promise<FollowUpBehavior> | undefined;
  return async (mode: EntryFollowUpMode | undefined): Promise<FollowUpBehavior> => {
    if (mode === 'queue' || mode === 'steer') return mode;
    setting ??= readFollowUpMode(db, userId);
    return setting;
  };
};

export type FollowUpModeResolver = (mode: EntryFollowUpMode) => Promise<FollowUpBehavior>;

/**
 * The leading follow-ups that steer the running turn, in queue order: the
 * first one sent in Queue mode, or that `canJoin` refuses, holds everything
 * behind it.
 */
export const takeLeadingSteers = async <T extends { followUpMode?: FollowUpBehavior }>(
  entries: T[],
  resolve: FollowUpModeResolver,
  canJoin: (entry: T) => boolean = () => true,
  /** A follow-up that steers whatever the behavior (a parent's steer of its sub-agent). */
  alwaysSteers: (entry: T) => boolean = () => false,
): Promise<T[]> => {
  const taken: T[] = [];
  for (const entry of entries) {
    if (!canJoin(entry)) break;
    if (!alwaysSteers(entry) && (await resolve(entryFollowUpMode(entry))) !== 'steer') break;
    taken.push(entry);
  }
  return taken;
};

/**
 * The behavior of the owner's first follow-up that `operationId` would take,
 * read without taking it; `undefined` when none waits for it. Entries bound to
 * another live run on the surface are that run's, so they never decide here.
 * A queue that cannot be read answers `setting`, so the owner's setting
 * decides as it did before follow-ups carried their own.
 */
export const headEntryFollowUpMode = async (
  scope: SteerQueueScope,
  operationId: string,
): Promise<EntryFollowUpMode | undefined> => {
  try {
    const entries = await redisService.steerQueue.peek<
      SteerQueueEntry & { followUpMode?: FollowUpBehavior; userId?: string }
    >(scope, operationId);
    const head = entries.find((entry) => entry.userId === scope.userId);
    return head && entryFollowUpMode(head);
  } catch (error) {
    log('Reading the head of the queue on %s failed: %O', scope.topicId, error);
    return 'setting';
  }
};
