import type { Client } from '@connectrpc/connect';
import type { TurnService } from '@lobechat/proto/agent-runtime/turn';
import type { ContextReplaySnapshot } from '@lobechat/types';

import type { ContextSnapshotStore } from '@/server/services/contextReplay';
import { redisService } from '@/server/services/redis';

/** The most `GetView` reads at once. */
const batchSize = 64;

/** For a turn that goes on: what its earlier requests added stays with the engine. */
export const nothingAdded: ContextSnapshotStore = {
  getMany: async () => ({ snapshots: {}, storeFailed: false }),
  replace: async () => {},
};

/**
 * What earlier requests added to the context. The Go engine keeps its own
 * snapshots. The ones of turns before the topic moved to it are in this
 * server's store. `previous` is what `TurnContext.snapshots_json` hands over:
 * those, and the ones of Go that were shortened here, for only Go writes to its
 * store.
 */
export function snapshotStore({ getView }: Pick<Client<typeof TurnService>, 'getView'>) {
  const previous: Record<string, string> = {};
  const own = redisService.contextReplay;
  const handOver = (snapshots: ContextReplaySnapshot[]) => {
    for (const snapshot of snapshots) previous[snapshot.invocationId] = JSON.stringify(snapshot);
  };

  const getMany: ContextSnapshotStore['getMany'] = async (userId, messageIds) => {
    const ids = [...new Set(messageIds)];
    const snapshots: Record<string, ContextReplaySnapshot> = {};
    for (let at = 0; at < ids.length; at += batchSize) {
      let wanted = ids.slice(at, at + batchSize);
      while (wanted.length > 0) {
        const view = await getView({ snapshotIds: wanted, snapshotUserId: userId });
        for (const { assistantMessageId, snapshotJson } of view.snapshots)
          if (snapshotJson) snapshots[assistantMessageId] = JSON.parse(snapshotJson);
        // A full response names what it left out. It always has one, or it would never end.
        if (view.remainingSnapshotIds.length >= wanted.length) break;
        wanted = view.remainingSnapshotIds;
      }
    }

    const older = await own.getMany(
      userId,
      ids.filter((id) => !snapshots[id]),
    );
    handOver(Object.values(older.snapshots));
    return {
      // In the order asked for, like the other store.
      snapshots: Object.fromEntries(
        ids.flatMap((id) => {
          const snapshot = snapshots[id] ?? older.snapshots[id];
          return snapshot ? [[id, snapshot] as const] : [];
        }),
      ),
      storeFailed: older.storeFailed,
    };
  };

  const replace: ContextSnapshotStore['replace'] = async (userId, snapshots) => {
    handOver(snapshots);
    // Overwrites only the ones this server's store has.
    await own.replace(userId, snapshots);
  };

  return { previous, store: { getMany, replace } };
}
