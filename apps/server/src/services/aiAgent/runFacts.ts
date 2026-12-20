import type { LobeChatDatabase } from '@lobechat/database';
import debug from 'debug';

import type { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { deviceGateway, type DeviceSystemInfo } from '@/server/services/deviceGateway';

const log = debug('lobe-server:ai-agent-service');

type UserSettings = Awaited<ReturnType<UserModel['getUserSettings']>>;
type UserPreferenceRow = Awaited<ReturnType<UserModel['getUserPreference']>>;
type TopicRow = Awaited<ReturnType<TopicModel['findById']>>;

export interface RunFactsSource {
  db: LobeChatDatabase;
  /**
   * The run user's settings row as the request already read it (for the market
   * token). A successful read only: a failed one leaves the turn to read (and
   * possibly fail) itself, so the remembered-failure contract below holds.
   */
  seededUserSettings?: { settings: UserSettings };
  userId: string;
  workspaceId?: string;
}

/**
 * Facts that cannot change within one turn, read once and shared by every
 * stage of it. The send window (tool discovery, then operation prep) asked
 * some of them twice: a routed device answered the same system-info RPC over
 * its WebSocket, and the user's settings row was read once for the market
 * access token behind LobeHub skills and again for the memory and timezone
 * settings. Each of those is a round trip between the user pressing send and
 * the operation existing.
 *
 * This only remembers answers, including the unhappy ones: an unreachable
 * device reports no system info and is not asked again, and a settings read
 * that failed keeps failing for the turn rather than passing as an empty row.
 */
export interface RunFacts {
  /** System info of a device routed for this run; one RPC per device and scope. */
  deviceSystemInfo: (
    deviceId: string,
    scope?: 'personal' | 'workspace',
  ) => Promise<DeviceSystemInfo | undefined>;
  /** Forget a topic row so the next `topic` read for it reads again. */
  invalidateTopic: (topicId: string) => void;
  /**
   * A topic row, read once per turn through the reader the first caller
   * supplies (its model carries the scope the read needs). A superseded run
   * rewrites the topic's metadata, so the supersede stage invalidates the
   * entry after interrupting and the next caller reads again.
   *
   * Rejects when the read fails; the failure is remembered, not retried.
   */
  topic: (topicId: string, readTopic: () => Promise<TopicRow>) => Promise<TopicRow>;
  /**
   * The run user's `users.preference`. Read for the Labs → Self-evolving switch, which gates
   * both expertise injection and the self-feedback intent tool of the same turn.
   *
   * Rejects when the read fails; the failure is remembered, not retried.
   */
  userPreference: () => Promise<UserPreferenceRow>;
  /**
   * A user's settings row. Asked for the market access token when resolving
   * LobeHub skills and for the memory / timezone settings of the turn.
   * Defaults to the run's own user; a share-visitor turn asks for the visitor.
   *
   * Rejects when the read fails, so a caller can tell that apart from a row
   * that simply has nothing set; the failure is remembered, not retried.
   */
  userSettings: (userId?: string) => Promise<UserSettings>;
  /** Reuse this turn's cached promises, issuing uncached database reads on the caller's transaction. */
  withDatabase?: (db: LobeChatDatabase) => RunFacts;
}

/** Remember the promise, not the value, so concurrent callers share one read. */
const memoize = <T>(read: (key: string, reader?: LobeChatDatabase) => Promise<T>) => {
  const pending = new Map<string, Promise<T>>();
  return (key: string, reader?: LobeChatDatabase): Promise<T> => {
    const hit = pending.get(key);
    if (hit) return hit;
    const promise = read(key, reader);
    pending.set(key, promise);
    return promise;
  };
};

const KEY_SEPARATOR = String.fromCodePoint(0);

/**
 * How old a device's system-info answer may be when a send reuses it. The
 * answer only changes when the client upgrades or the daemon moves, and the
 * send path asked for it on every turn (240–620ms over the device's
 * WebSocket); three minutes covers a burst of sends without hiding a client
 * upgrade for long.
 */
export const DEVICE_SYSTEM_INFO_MAX_AGE_MS = 3 * 60 * 1000;

export const createRunFacts = ({
  db,
  seededUserSettings,
  userId,
  workspaceId,
}: RunFactsSource): RunFacts => {
  const readDeviceSystemInfo = memoize(async (key: string) => {
    const [deviceId, scope] = key.split(KEY_SEPARATOR);
    // Workspace devices need the workspace id to resolve their connection;
    // personal ones (including a workspace run routed to the caller's own
    // machine) must not receive it.
    return deviceGateway.queryDeviceSystemInfo(
      userId,
      deviceId,
      scope === 'workspace' ? workspaceId : undefined,
      { maxAgeMs: DEVICE_SYSTEM_INFO_MAX_AGE_MS },
    );
  });

  // A failed read stays a failure: callers distinguish it from an empty row.
  // `execAgent` leaves memory injection at its conservative default when this
  // rejects, which swallowing here would silently turn into "memory enabled".
  // The rejected promise is remembered too, so one turn does not retry.
  const readUserSettings = memoize(async (targetUserId: string, reader = db) => {
    // The seed is the run user's own row only; another user's (a share
    // visitor's) is still read for that user.
    if (targetUserId === userId && seededUserSettings) return seededUserSettings.settings;
    try {
      return await new UserModel(reader, targetUserId).getUserSettings();
    } catch (error) {
      log('runFacts: failed to read settings for %s: %O', targetUserId, error);
      throw error;
    }
  });

  const topics = new Map<string, Promise<TopicRow>>();
  const readTopic = (topicId: string, read: () => Promise<TopicRow>): Promise<TopicRow> => {
    const hit = topics.get(topicId);
    if (hit) return hit;
    // Remember the promise, failure included, like the other reads.
    const promise = read().catch((error: unknown) => {
      log('runFacts: failed to read topic %s: %O', topicId, error);
      throw error;
    });
    topics.set(topicId, promise);
    return promise;
  };

  let userPreference: Promise<UserPreferenceRow> | undefined;
  const readUserPreference = (reader: LobeChatDatabase) => {
    userPreference ??= (async () => {
      try {
        return await new UserModel(reader, userId).getUserPreference();
      } catch (error) {
        log('runFacts: failed to read preference for %s: %O', userId, error);
        throw error;
      }
    })();
    return userPreference;
  };

  const withDatabase = (reader: LobeChatDatabase): RunFacts => ({
    deviceSystemInfo: (deviceId, scope) =>
      readDeviceSystemInfo([deviceId, scope ?? 'personal'].join(KEY_SEPARATOR)),
    invalidateTopic: (topicId) => {
      topics.delete(topicId);
    },
    topic: readTopic,
    userPreference: () => readUserPreference(reader),
    userSettings: (targetUserId) => readUserSettings(targetUserId ?? userId, reader),
    withDatabase,
  });
  return withDatabase(db);
};
