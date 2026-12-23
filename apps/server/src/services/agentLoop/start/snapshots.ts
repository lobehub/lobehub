import type { Client } from '@connectrpc/connect';
import type { ContextReplaySnapshot } from '@lobechat/types';

import type { TurnService } from '@/server/modules/AgentLoop/proto/turn_pb';
import type { ReadContextSnapshots } from '@/server/services/contextReplay';
import { redisService } from '@/server/services/redis';

/** The most `GetView` reads at once. */
const batchSize = 64;

/**
 * Reads what earlier requests added to the context. The Go engine keeps its own
 * snapshots. The ones of turns before the topic moved to it are in this
 * server's store, and are what `TurnContext.snapshots_json` hands over.
 */
export function snapshotReader({ getView }: Pick<Client<typeof TurnService>, 'getView'>) {
  const previous: Record<string, string> = {};

  const read: ReadContextSnapshots = async (userId, messageIds) => {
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

    const older = await redisService.contextReplay.getMany(
      userId,
      ids.filter((id) => !snapshots[id]),
    );
    for (const [id, snapshot] of Object.entries(older.snapshots))
      previous[id] = JSON.stringify(snapshot);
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

  return { previous, read };
}
