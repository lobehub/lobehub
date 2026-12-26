import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { UserModel } from '../user';

const userId = 'user-bio-test';
const serverDB: LobeChatDatabase = await getTestDB();
const userModel = new UserModel(serverDB, userId);
const mockDecryptor = vi.fn().mockResolvedValue({});

describe('UserModel bio', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values({ email: 'bio@example.com', id: userId });
  });

  afterEach(async () => {
    await serverDB.delete(users);
    vi.clearAllMocks();
  });

  it('defaults bio to null and persists updates and clears in getUserState', async () => {
    const initial = await userModel.getUserState(mockDecryptor);
    expect(initial.bio).toBeNull();

    await userModel.updateUser({ bio: 'Building AI agents' });
    const updated = await userModel.getUserState(mockDecryptor);
    expect(updated.bio).toBe('Building AI agents');

    await userModel.updateUser({ bio: null });
    const cleared = await userModel.getUserState(mockDecryptor);
    expect(cleared.bio).toBeNull();
  });
});
