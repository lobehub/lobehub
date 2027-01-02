// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { passkey, users } from '../../schemas';
import { PasskeyModel } from '../passkey';

const serverDB = await getTestDB();
const userId = 'passkey-model-test';
const otherUserId = 'passkey-model-test-other';

describe('PasskeyModel', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  });
  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('should only list the passkeys of the user', async () => {
    const values = { name: 'Phone', publicKey: 'public', rpId: 'example.com' };
    await serverDB.insert(passkey).values([
      { ...values, credentialID: 'mine', id: '1', userId },
      { ...values, credentialID: 'theirs', id: '2', userId: otherUserId },
    ]);

    expect(await new PasskeyModel(serverDB, userId).list()).toEqual([
      { credentialId: 'mine', name: 'Phone', rpId: 'example.com' },
    ]);
  });
});
