// @vitest-environment node
import { FAVORITE_MODELS_LIMIT } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { UserModel } from '../user';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'user-favorite-models-test';

const cleanup = async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values({ id: userId, preference: { topicGroupMode: 'byTime' } });
});

afterEach(cleanup);

describe('UserModel.setFavoriteModel', () => {
  const model = () => new UserModel(serverDB, userId);
  const readPreference = async () =>
    (await serverDB.query.users.findFirst({ where: eq(users.id, userId) }))?.preference as Record<
      string,
      unknown
    >;

  const sonnet = { model: 'claude-sonnet-5-5', provider: 'lobehub' };
  const sonnetByok = { model: 'claude-sonnet-5-5', provider: 'anthropic' };

  it('stores starred models newest first and keeps other preference fields', async () => {
    await model().setFavoriteModel(sonnet, true);
    expect(await model().setFavoriteModel(sonnetByok, true)).toEqual([sonnetByok, sonnet]);
    expect(await readPreference()).toMatchObject({
      favoriteModels: [sonnetByok, sonnet],
      topicGroupMode: 'byTime',
    });
  });

  it('unstars only the same model of the same provider', async () => {
    await model().setFavoriteModel(sonnet, true);
    await model().setFavoriteModel(sonnetByok, true);
    expect(await model().setFavoriteModel(sonnet, false)).toEqual([sonnetByok]);
  });

  it('moves a model starred again to the front without duplicating it', async () => {
    await model().setFavoriteModel(sonnet, true);
    await model().setFavoriteModel(sonnetByok, true);
    expect(await model().setFavoriteModel(sonnet, true)).toEqual([sonnet, sonnetByok]);
  });

  it('keeps both stars when two clients star at once', async () => {
    await Promise.all([
      model().setFavoriteModel(sonnet, true),
      model().setFavoriteModel(sonnetByok, true),
    ]);
    expect((await readPreference()).favoriteModels).toHaveLength(2);
  });

  it('survives a generic preference write', async () => {
    await model().setFavoriteModel(sonnet, true);
    await model().updatePreference({ topicSortBy: 'updatedAt' });
    expect((await readPreference()).favoriteModels).toEqual([sonnet]);
  });

  it('caps the list, evicting the oldest star', async () => {
    for (let i = 0; i <= FAVORITE_MODELS_LIMIT; i++) {
      await model().setFavoriteModel({ model: `m-${i}`, provider: 'p' }, true);
    }
    const stored = (await readPreference()).favoriteModels as { model: string }[];
    expect(stored).toHaveLength(FAVORITE_MODELS_LIMIT);
    expect(stored[0].model).toBe(`m-${FAVORITE_MODELS_LIMIT}`);
    expect(stored.some((item) => item.model === 'm-0')).toBe(false);
  });
});
