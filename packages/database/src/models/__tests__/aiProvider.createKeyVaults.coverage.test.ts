// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { aiProviders, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AiProviderModel } from '../aiProvider';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'ai-provider-create-keyvaults-cov-user';

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  // ai_providers cascade from the user.
  await serverDB.delete(users).where(eq(users.id, userId));
});

const storedKeyVaults = async (id: string) => {
  const row = await serverDB.query.aiProviders.findFirst({
    where: and(eq(aiProviders.id, id), eq(aiProviders.userId, userId)),
  });
  return row?.keyVaults;
};

describe('AiProviderModel.create with key vaults', () => {
  it('stores the given key vaults without their cleared (null) entries', async () => {
    const model = new AiProviderModel(serverDB, userId);

    await model.create({
      id: 'cov-custom-keyvaults',
      keyVaults: { apiKey: 'sk-cov', baseURL: null },
      name: 'Custom with keys',
      source: 'custom',
    });

    expect(JSON.parse((await storedKeyVaults('cov-custom-keyvaults'))!)).toEqual({
      apiKey: 'sk-cov',
    });
  });

  it('hands the cleaned key vaults to the encryptor', async () => {
    const model = new AiProviderModel(serverDB, userId);
    const seen: string[] = [];

    await model.create(
      {
        id: 'cov-custom-encrypted',
        keyVaults: { apiKey: 'sk-secret', apiVersion: null },
        name: 'Custom encrypted',
        source: 'custom',
      },
      async (plain) => {
        seen.push(plain);
        return `enc:${plain}`;
      },
    );

    expect(seen).toEqual([JSON.stringify({ apiKey: 'sk-secret' })]);
    expect(await storedKeyVaults('cov-custom-encrypted')).toBe(
      `enc:${JSON.stringify({ apiKey: 'sk-secret' })}`,
    );
  });

  it('stores addresses without the white space around them and other fields as given', async () => {
    const model = new AiProviderModel(serverDB, userId);

    await model.create({
      id: 'cov-custom-padded',
      keyVaults: {
        apiKey: ' sk-cov ',
        baseURL: ' https://api.example.com/v1\n',
        customHeaders: { baseURL: ' kept ' },
      },
      name: 'Custom with a padded address',
      source: 'custom',
    });

    expect(JSON.parse((await storedKeyVaults('cov-custom-padded'))!)).toEqual({
      apiKey: ' sk-cov ',
      baseURL: 'https://api.example.com/v1',
      customHeaders: { baseURL: ' kept ' },
    });
  });
});
