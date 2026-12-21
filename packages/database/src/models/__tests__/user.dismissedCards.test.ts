import { MAX_DISMISSED_CARDS } from '@lobechat/const/dismissedCards';
import { UserPreferenceSchema } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { UserModel } from '../user';

const userId = 'user-dismissed-cards-test';

const serverDB: LobeChatDatabase = await getTestDB();
const userModel = new UserModel(serverDB, userId);

const readPreference = async () =>
  (await serverDB.query.users.findFirst({ where: eq(users.id, userId) }))?.preference as Record<
    string,
    unknown
  >;

describe('UserModel dismissed cards', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values({ id: userId, preference: { topicGroupMode: 'byTime' } });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('adds keys once and keeps the other preference fields', async () => {
    await userModel.addDismissedCards(['coding-plan-delivered:p1']);
    const stored = await userModel.addDismissedCards([
      'coding-plan-delivered:p1',
      'coding-plan-hidden:p2',
    ]);

    expect(stored).toEqual(['coding-plan-delivered:p1', 'coding-plan-hidden:p2']);
    expect(await readPreference()).toMatchObject({
      dismissedCards: stored,
      topicGroupMode: 'byTime',
    });
  });

  it('writes nothing when every key is already stored', async () => {
    await userModel.addDismissedCards(['a']);
    const before = await readPreference();

    expect(await userModel.addDismissedCards(['a'])).toEqual(['a']);
    expect(await readPreference()).toEqual(before);
  });

  it('returns an empty list for a user that no longer exists', async () => {
    const gone = new UserModel(serverDB, 'user-dismissed-cards-deleted');

    expect(await gone.addDismissedCards(['a'])).toEqual([]);
  });

  it('keeps only the newest keys once the cap is reached', async () => {
    await userModel.addDismissedCards(
      Array.from({ length: MAX_DISMISSED_CARDS }, (_, i) => `k${i}`),
    );

    const stored = await userModel.addDismissedCards(['newest']);

    expect(stored).toHaveLength(MAX_DISMISSED_CARDS);
    expect(stored[0]).toBe('k1');
    expect(stored.at(-1)).toBe('newest');
  });

  it('keeps both clients keys when they close cards at the same time', async () => {
    const other = new UserModel(serverDB, userId);
    await Promise.all([
      userModel.addDismissedCards(['from-web']),
      other.addDismissedCards(['from-desktop']),
    ]);

    expect([...((await readPreference()).dismissedCards as string[])].sort()).toEqual([
      'from-desktop',
      'from-web',
    ]);
  });

  it('is not overwritten by a stale client saving its whole preference', async () => {
    await userModel.addDismissedCards(['a', 'b']);

    const stale = UserPreferenceSchema.parse({
      dismissedCards: ['x'],
      topicGroupMode: 'byProject',
    });
    await userModel.updatePreference(stale);

    expect(await readPreference()).toMatchObject({
      dismissedCards: ['a', 'b'],
      topicGroupMode: 'byProject',
    });
  });
});
