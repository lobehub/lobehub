// @vitest-environment node
import { eq } from 'drizzle-orm';
import type { AiModelSettings } from 'model-bank';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { aiModels, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AiModelModel } from '../aiModel';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'ai-model-legacy-effort-user-id';
const aiModelModel = new AiModelModel(serverDB, userId);

const PROVIDER = 'my-openai-compatible';
const MODEL = 'deepseek-v4.1-flash';

// The custom-model form before `settings.reasoningEffort` stored the effort as an
// extend param; a self-hosted server that has not run scripts/migrateReasoningEffort
// still holds rows like this one. The current `AiModelSettings` type no longer
// admits legacy keys, hence the cast for these stored-by-the-old-version values.
const legacySettings = (extendParams: string[]) => ({ extendParams }) as unknown as AiModelSettings;

const insertLegacyRow = () =>
  serverDB.insert(aiModels).values({
    enabled: true,
    id: MODEL,
    providerId: PROVIDER,
    settings: legacySettings(['deepseekV4GAReasoningEffort', 'enableReasoning']),
    source: 'custom',
    type: 'chat',
    userId,
  });

const currentSettings = {
  extendParams: ['enableReasoning'],
  reasoningEffort: { controlsThinking: true, levels: ['none', 'low', 'high', 'max'] },
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('AiModelModel legacy effort extend params (#24209)', () => {
  it('getAllModels reads a legacy effort extend param as settings.reasoningEffort', async () => {
    await insertLegacyRow();

    const [row] = await aiModelModel.getAllModels();

    expect(row.settings).toEqual(currentSettings);
  });

  it('getModelListByProviderId reads a legacy effort extend param as settings.reasoningEffort', async () => {
    await insertLegacyRow();

    const [row] = await aiModelModel.getModelListByProviderId(PROVIDER);

    expect(row.settings).toEqual(currentSettings);
  });

  it('findByIdAndProvider reads a legacy effort extend param as settings.reasoningEffort', async () => {
    await insertLegacyRow();

    const row = await aiModelModel.findByIdAndProvider(MODEL, PROVIDER);

    expect(row?.settings).toEqual(currentSettings);
  });

  it('findById reads a legacy effort extend param as settings.reasoningEffort', async () => {
    await insertLegacyRow();

    const row = await aiModelModel.findById(MODEL);

    expect(row?.settings).toEqual(currentSettings);
  });

  it('only drops the legacy key when the provider card declares the effort', async () => {
    await serverDB.insert(aiModels).values({
      enabled: true,
      id: 'deepseek-v4-flash',
      providerId: 'deepseek',
      settings: legacySettings(['deepseekV4GAReasoningEffort']),
      type: 'chat',
      userId,
    });

    const row = await aiModelModel.findByIdAndProvider('deepseek-v4-flash', 'deepseek');

    expect(row?.settings).toEqual({});
  });
});
