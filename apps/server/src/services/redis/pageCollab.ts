import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('lobechat');

const PROJECTION_TTL_SECONDS = 24 * 60 * 60;
// Outlives any editing session; the edit lock, not this, says when the member is done.
const SINGLE_WRITER_TTL_SECONDS = 24 * 60 * 60;

export const pageCollab = {
  /**
   * A digest of the body the last projection of a page's room wrote. `null` when
   * unknown — no Redis, expired, or never projected — so the caller cannot tell
   * whether something else wrote the body since.
   */
  async lastProjectedBody(documentId: string): Promise<string | null> {
    const redis = await getClient();
    if (!redis) return null;
    try {
      return await redis.get(RedisKeys.lobechat.pageProjection(documentId));
    } catch {
      return null;
    }
  },

  async rememberProjectedBody(documentId: string, digest: string): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis
      .set(RedisKeys.lobechat.pageProjection(documentId), digest, { ex: PROJECTION_TTL_SECONDS })
      .catch(() => undefined);
  },

  /**
   * The state vector of the room state the stored page was last written from. A
   * room still at that state holds nothing the stored page does not show. `null`
   * when none is recorded (never written, or expired); `undefined` when Redis is
   * unavailable, so nobody can tell.
   */
  async lastPersistedRoomState(documentId: string): Promise<Uint8Array | null | undefined> {
    const redis = await getClient();
    if (!redis) return undefined;
    try {
      const value = await redis.get(RedisKeys.lobechat.pageRoomState(documentId));
      return value ? new Uint8Array(Buffer.from(value, 'base64')) : null;
    } catch {
      return undefined;
    }
  },

  /**
   * Marks a page whose members left its size-blocked room to trim it alone on its
   * stored body. Best effort: without Redis nothing is marked.
   */
  async markSingleWriter(documentId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis
      .set(RedisKeys.lobechat.pageSingleWriter(documentId), '1', { ex: SINGLE_WRITER_TTL_SECONDS })
      .catch(() => undefined);
  },

  /** Whether {@link markSingleWriter} marked the page; false when Redis is unavailable. */
  async isSingleWriterMarked(documentId: string): Promise<boolean> {
    const redis = await getClient();
    if (!redis) return false;
    try {
      return !!(await redis.get(RedisKeys.lobechat.pageSingleWriter(documentId)));
    } catch {
      return false;
    }
  },

  async clearSingleWriter(documentId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis.del(RedisKeys.lobechat.pageSingleWriter(documentId)).catch(() => undefined);
  },

  async rememberPersistedRoomState(documentId: string, stateVector: Uint8Array): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis
      .set(
        RedisKeys.lobechat.pageRoomState(documentId),
        Buffer.from(stateVector).toString('base64'),
        { ex: PROJECTION_TTL_SECONDS },
      )
      .catch(() => undefined);
  },
};
