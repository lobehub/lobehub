import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { channelRunMetadata, type FollowUpBehavior, RequestTrigger } from '@lobechat/types';
import { and, desc, eq, gte, isNull, type SQL, sql } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { UserModel } from '@/database/models/user';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { goOperation } from '@/database/utils/operationSource';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { redisService } from '@/server/services/redis';
import type { HostStore } from '@/server/services/redis/agentRuntimeHost';
import {
  STEER_QUEUE_MAX_ENTRIES,
  type SteerQueueScope,
  SteerQueueWriteUnknownError,
} from '@/server/services/redis/steerQueue';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { buildUserTurnMetadata } from '../../aiAgent/pipeline/userTurnMetadata';
import { timezoneFromSettings } from '../../aiAgent/sentAt';
import type { QueuedFollowUp } from '../../aiAgent/steerQueue';
import { canJoinTurn, type RunningTurn } from '../../aiAgent/steerQueue/eligibility';
import {
  createFollowUpModeResolver,
  entryFollowUpMode,
} from '../../aiAgent/steerQueue/entryFollowUpMode';
import { readEndedRuns } from '../../aiAgent/steerQueue/leftBehind';
import { unwrittenFollowUps } from '../../aiAgent/steerQueue/written';
import { type HostOperation, isEnded } from '../host/operation';
import {
  followUpOf,
  forgetSteer,
  type GivenSteer,
  givenSteer,
  keepSteer,
  steerKeptMs,
  steersReturned,
} from '../host/steers';
import { findTurn } from './access';
import { conflictOf } from './client';
import { type TurnServices, turnServices } from './services';

/** Go took it, took it back, has no room, or can take nothing any more. */
type Given = 'accepted' | 'ended' | 'full' | 'withdrawn';

export type Queued = 'ended' | 'full' | 'queued' | 'unavailable' | 'unknown';

type Services = Pick<TurnServices, 'db' | 'signal' | 'stores' | 'view'>;

/** Which of the settings of its start decide whether a message may join a turn. */
const settingsOf = ({ agentId, metadata }: HostOperation): RunningTurn => ({
  ...(metadata?.turn as { followUpSettings?: RunningTurn } | undefined)?.followUpSettings,
  agentId,
});

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** `op_<ms>_…` of `goOperationId`. */
const acceptedAt = ({ turnId }: GivenSteer) => Number(turnId.split('_')[1]);
const isLater = (given: GivenSteer | undefined, than: GivenSteer | undefined) =>
  !!given && (!than || acceptedAt(given) > acceptedAt(than));

export class TurnFollowUps {
  constructor(private readonly services: Services) {}

  /** Hands a message to the running turn. The same entry can be handed over again. */
  private async give(operation: HostOperation, entry: QueuedFollowUp, queued = 0): Promise<Given> {
    const { db, signal, stores } = this.services;
    const store = stores.storeOf(operation);
    const { agentSender, externalOrigin, request } = entry;
    if (agentSender || externalOrigin) {
      // From here on the turn does not only answer what its user typed.
      const model = new AgentOperationModel(
        db,
        operation.userId,
        operation.workspaceId ?? undefined,
      );
      if (
        !(await model.mergeMetadata(operation.id, channelRunMetadata({ requesterAuthored: false })))
      )
        return 'ended';
    }
    const { editorData } = request.userMessage ?? {};
    const settings = await new UserModel(db, operation.userId).getUserSettings().catch(() => null);
    await keepSteer(store, operation, { entry, turnId: operation.id });
    const response = await signal({
      actorId: entry.userId,
      kind: {
        case: 'steer',
        value: {
          editorDataJson: editorData && JSON.stringify(editorData),
          id: entry.id,
          joinOnly: entry.joinOnly,
          metadataJson: JSON.stringify({
            ...buildUserTurnMetadata({
              agentSender,
              externalOrigin,
              steer: true,
              trigger: request.trigger ?? RequestTrigger.Chat,
            }),
            turnLink: { queuedEntryIds: [entry.id] },
          }),
          queued,
          relayHops: agentSender?.hop,
          senderId: entry.userId,
          sentAtMs: BigInt(entry.createdAt),
          text: request.prompt,
          timeZone: timezoneFromSettings(settings),
        },
      },
      signalId: entry.id,
      turnId: operation.id,
    });
    const status = response?.status;
    if (status === SignalStatus.ACCEPTED || status === SignalStatus.DUPLICATE) return 'accepted';
    if (response && status === SignalStatus.CONFLICT) {
      // The number of waiting messages may differ from the first time.
      if (conflictOf(response) === 'signal') return 'accepted';
      return 'withdrawn';
    }
    await forgetSteer(store, operation, entry.id);
    await this.forgetEarlier(operation, entry.id, store);
    return status === SignalStatus.FULL ? 'full' : 'ended';
  }

  /**
   * Where the turns of a conversation keep what they were given. A topic without a Go turn never
   * depends on the Go store, nor one without a marked turn on the store of those.
   */
  private async placesOf(topicId: string): Promise<HostStore[]> {
    const { db, stores } = this.services;
    const newestTurn = async (...conditions: SQL[]) => {
      const [turn] = await db
        .select({ metadata: agentOperations.metadata })
        .from(agentOperations)
        .where(and(eq(agentOperations.topicId, topicId), goOperation(), ...conditions))
        .orderBy(desc(agentOperations.createdAt))
        .limit(1);
      return turn;
    };
    const turn = await newestTurn();
    if (!turn) return [];
    const marked = await newestTurn(
      // What a turn was given is not kept any longer. It saves reading all of a long topic.
      gte(agentOperations.createdAt, new Date(Date.now() - 2 * steerKeptMs)),
      sql`COALESCE(${agentOperations.metadata} #>> '{turn,hostStore}', '') <> ''`,
    );
    return [...new Set([stores.main, ...(marked ? [stores.storeOf(marked)] : [])])];
  }

  /** What an earlier turn of the conversation was given, whichever it was. */
  private async givenIn(scope: SteerQueueScope, id: string) {
    const places = await this.placesOf(scope.topicId);
    const given = await Promise.all(places.map((store) => givenSteer(store, scope, id)));
    // One that a turn gave back can have gone to the next, which has its keys elsewhere.
    return given.reduce((last, next) => (isLater(next, last) ? next : last), undefined);
  }

  /**
   * After a turn refused a message, one that had it before must not count again: the engine answers
   * a signal it knows as it did the first time, so the message would seem to wait there. With the
   * keys of both in one store, the later turn has replaced it.
   */
  private async forgetEarlier(operation: HostOperation, id: string, own: HostStore) {
    if (!operation.topicId) return;
    try {
      const places = await this.placesOf(operation.topicId);
      await Promise.all(
        places.filter((store) => store !== own).map((store) => forgetSteer(store, operation, id)),
      );
    } catch (error) {
      turnLog.warn('Could not forget which earlier turn had a message', {
        error,
        operationId: operation.id,
      });
    }
  }

  /**
   * What became of a message an earlier request handed to a turn, before
   * anything is decided anew. Undefined when no turn got it.
   */
  async given(scope: SteerQueueScope, id: string): Promise<'queued' | 'taken' | undefined> {
    const { db } = this.services;
    const before = await this.givenIn(scope, id);
    if (!before) return;
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, before.turnId));
    if (operation) {
      const outcome = await this.give(operation, before.entry);
      if (outcome === 'accepted') return 'queued';
      if (outcome === 'withdrawn') return 'taken';
    }
    const state = await redisService.steerQueue.entryState(scope, id);
    if (state === 'queued') return 'queued';
    if (state === 'delivering' || state === 'taken') return 'taken';
    return (await unwrittenFollowUps(db, scope, [before.entry])).length ? undefined : 'taken';
  }

  /** Text that may join goes to the turn, anything else and all behind it into the queue. */
  async queue(turnId: string, entry: QueuedFollowUp, scope: SteerQueueScope): Promise<Queued> {
    try {
      const operation = await findTurn(this.services.db, turnId);
      const { delivering, waiting } = await redisService.steerQueue.snapshot(scope);
      const queued = waiting.length + delivering.length;
      const before = await givenSteer(this.services.stores.storeOf(operation), scope, entry.id);
      const ahead = (
        await this.waiting(scope, turnId, await this.endedRuns(operation, scope))
      ).some(({ id }) => id !== entry.id);
      if (before?.turnId === turnId || (!ahead && (await this.joins(operation, entry)))) {
        // An accepted turn is on its way to Go for a moment.
        for (const wait of [200, 800, undefined]) {
          const outcome = await this.give(operation, entry, queued);
          if (outcome === 'full') return 'full';
          if (outcome !== 'ended') return 'queued';
          const now = await findTurn(this.services.db, turnId);
          if (isEnded(now) || (now.metadata?.turn as { epoch?: number } | undefined)?.epoch)
            return 'ended';
          if (wait) await pause(wait);
        }
      }
      return await this.append(operation, entry, scope, queued);
    } catch (error) {
      turnLog.error('A message may or may not have been queued', { error, operationId: turnId });
      return 'unknown';
    }
  }

  private async append(
    operation: HostOperation,
    entry: QueuedFollowUp,
    scope: SteerQueueScope,
    queued: number,
  ): Promise<Queued> {
    const { steers } = await this.services.view({ turnId: operation.id, visibility: 'owner' });
    if (queued + steers.length >= STEER_QUEUE_MAX_ENTRIES) return 'full';
    const length = await redisService.steerQueue
      .append(scope, entry, operation.id)
      .catch((error) => {
        if (error instanceof SteerQueueWriteUnknownError) return undefined;
        throw error;
      });
    if (length === undefined) return 'unknown';
    if (length === 'full') return 'full';
    if (length === 'notStored') return 'unavailable';
    if (length !== 'taken')
      await this.advance(operation, scope, entry.id).catch((error) =>
        // The message waits for the end of the turn.
        turnLog.error('The queue of a turn could not be advanced', {
          error,
          operationId: operation.id,
        }),
      );
    return 'queued';
  }

  /** Whether this turn could take the message in, by the settings it started with. */
  async couldJoin(turnId: string, entry: QueuedFollowUp) {
    return this.joins(await findTurn(this.services.db, turnId), entry);
  }

  private joins = async (operation: HostOperation, entry: QueuedFollowUp) =>
    canJoinTurn(entry, settingsOf(operation)) && (await this.mode(entry)) === 'steer';

  private mode = async (entry: QueuedFollowUp): Promise<FollowUpBehavior> =>
    entry.subAgentSteer
      ? 'steer'
      : createFollowUpModeResolver(this.services.db, entry.userId)(entryFollowUpMode(entry));

  /** With `ended`, also what those runs left. */
  private waiting = async (scope: SteerQueueScope, turnId: string, ended?: string[]) =>
    (await redisService.steerQueue.peek<QueuedFollowUp>(scope, turnId, ended)).filter(
      ({ userId }) => userId === scope.userId,
    );

  /** Runs that ended, for example a stopped one, whose messages are still in the queue. */
  private endedRuns = async (operation: HostOperation, scope: SteerQueueScope) =>
    (
      await readEndedRuns(
        { db: this.services.db, workspaceId: operation.workspaceId },
        scope,
        operation.id,
      )
    ).ended;

  /**
   * Looks at what is first in the queue now. The turn takes it in, or ends
   * early when it needs a turn of its own. After a decision a turn leaves alone
   * what waited before, until `newest` came behind it. So it does with what a
   * stopped turn left, which goes along with the first message that may join.
   */
  private async advance(operation: HostOperation, scope: SteerQueueScope, newest?: string) {
    const [own] = await this.waiting(scope, operation.id);
    if (!own || (await this.mode(own)) !== 'steer') return;
    const waiting = await this.waiting(scope, operation.id, await this.endedRuns(operation, scope));
    for (const [index, entry] of waiting.entries()) {
      if (await this.joins(operation, entry)) {
        // In both places until the queue lets go. An entry is only delivered once.
        const outcome = await this.give(operation, entry, waiting.length - index - 1);
        if (outcome === 'full' || outcome === 'ended') return;
        await redisService.steerQueue.remove(scope, entry.id);
        continue;
      }
      if (!entry.joinOnly && (await this.mode(entry)) === 'steer')
        await this.services.signal({
          actorId: entry.userId,
          kind: { case: 'finishEarly', value: { entryId: entry.id } },
          signalId: ['early', entry.id, ...(newest && newest !== entry.id ? [newest] : [])].join(
            ':',
          ),
          turnId: operation.id,
        });
      return;
    }
  }

  /** The turn somebody types behind, or the last one, which may still hold messages. */
  private async newest({ threadId, topicId, userId }: SteerQueueScope) {
    const [operation] = await this.services.db
      .select()
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.topicId, topicId),
          threadId ? eq(agentOperations.threadId, threadId) : isNull(agentOperations.threadId),
          eq(agentOperations.userId, userId),
          isNull(agentOperations.parentOperationId),
          goOperation(),
        ),
      )
      .orderBy(desc(agentOperations.createdAt))
      .limit(1);
    return operation as HostOperation | undefined;
  }

  /** What a turn holds and has not taken in yet. */
  async held(scope: SteerQueueScope): Promise<QueuedFollowUp[]> {
    const operation = await this.newest(scope);
    if (!operation) return [];
    const { steers } = await this.services.view({ turnId: operation.id, visibility: 'owner' });
    if (!steers.length) return [];
    const store = this.services.stores.storeOf(operation);
    if (await steersReturned(store, operation.id)) return [];
    return Promise.all(steers.map((steer) => followUpOf(store, operation, steer)));
  }

  /** Follows the withdrawal of a message from the queue. */
  async withdrawn(scope: SteerQueueScope, entry: string) {
    const operation = await this.newest(scope);
    if (!operation || isEnded(operation)) return;
    // The turn may have been asked to end early for it.
    await this.withdraw(operation, scope.userId, entry);
    await this.advance(operation, scope);
  }

  private withdraw = ({ id }: Pick<HostOperation, 'id'>, actorId: string, entryId: string) =>
    this.services.signal({
      actorId,
      kind: { case: 'withdrawSteer', value: { id: entryId } },
      signalId: `withdraw:${entryId}`,
      turnId: id,
    });

  /** Takes a message back from the turn that got it. Undefined when none did. */
  async takeBack(
    scope: SteerQueueScope,
    id: string,
  ): Promise<'delivering' | 'removed' | 'taken' | undefined> {
    const before = await this.givenIn(scope, id);
    if (!before || before.entry.userId !== scope.userId) return;
    const response = await this.withdraw({ id: before.turnId }, scope.userId, id);
    const status = response?.status;
    if (status === SignalStatus.ACCEPTED || status === SignalStatus.DUPLICATE) return 'removed';
    if (status === SignalStatus.CONFLICT) return 'taken';
    // The turn is over. What it did not take in goes back to the queue.
    const state = await redisService.steerQueue.entryState(scope, id, { remove: true });
    if (state === 'removed' || state === 'taken' || state === 'delivering') return state;
    const open = await unwrittenFollowUps(this.services.db, scope, [before.entry]);
    return open.length ? 'delivering' : 'taken';
  }
}

/** Undefined on a server without the Go engine. */
export const turnFollowUps = (db: LobeChatDatabase) =>
  readGoAgentRuntimeDeployment() ? new TurnFollowUps(turnServices(db)) : undefined;
