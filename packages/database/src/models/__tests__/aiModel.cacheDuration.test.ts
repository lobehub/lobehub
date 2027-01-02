// @vitest-environment node
import { eq } from 'drizzle-orm';
import { UpdateAiModelSchema } from 'model-bank';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users, workspaces } from '../../schemas';
import { AiModelModel } from '../aiModel';

const db = await getTestDB();
const userId = 'cache-editor';
const workspaceId = 'cache-workspace';
const workspace = new AiModelModel(db, userId, workspaceId);
const id = 'claude-sonnet-4-6';
const seed = UpdateAiModelSchema.parse({
  abilities: { vision: true },
  cacheDurationOnly: true,
  config: { deploymentName: 'shared' },
  contextWindowTokens: 64_000,
  displayName: 'Shared',
  editedSettings: ['contextCachingTTL', 'extendParams'],
  settings: { contextCachingTTL: '5m', extendParams: ['disableContextCaching'] },
  type: 'chat',
});

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(workspaces).values({
    id: workspaceId,
    name: 'Test',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

it.each([
  { contextWindowTokens: 200_000 },
  { displayName: 'Mine' },
  { abilities: { functionCall: true } },
  { config: { deploymentName: 'mine' } },
  { settings: { searchImpl: 'tool' } },
  { type: 'image' },
  { source: 'custom' },
  { source: 'remote' },
] as const)('protects a definition saved in another tab (%o)', async (definition) => {
  const provider = 'source' in definition ? 'bedrock' : 'anthropic';
  await workspace.update(id, provider, definition);
  const read = () => workspace.findByIdAndProvider(id, provider);
  const before = { ...(await read()), accessedAt: expect.any(Date), updatedAt: expect.any(Date) };

  await workspace.update(id, provider, seed);
  expect(await read()).toEqual({
    ...before,
    settings: { ...before.settings, contextCachingTTL: '5m' },
  });

  await workspace.update(id, provider, { ...seed, settings: {} });
  expect(await read()).toEqual(before);
});

it.each(['new', 'order', 'toggle'])('seeds the first definition on a %s row', async (kind) => {
  if (kind === 'order')
    await workspace.update(id, 'bedrock', { sort: 3, abilities: null, settings: null });
  if (kind === 'toggle')
    await workspace.update(id, 'bedrock', { enabled: false, source: 'builtin' });
  await workspace.update(id, 'bedrock', seed);
  expect(await workspace.findByIdAndProvider(id, 'bedrock')).toMatchObject({
    abilities: seed.abilities,
    config: seed.config,
    contextWindowTokens: seed.contextWindowTokens,
    displayName: seed.displayName,
    settings: seed.settings,
  });
});

it.each([
  [undefined, 'anthropic'],
  [workspaceId, 'openai'],
] as const)('leaves ordinary writes alone for workspace %s on %s', async (scope, provider) => {
  const model = new AiModelModel(db, userId, scope);
  await model.create({ displayName: 'Mine', id, providerId: provider });
  await model.update(id, provider, seed);
  expect((await model.findByIdAndProvider(id, provider))?.displayName).toBe('Shared');
});

it('does not use the marker without an edited cache duration', async () => {
  await workspace.create({ displayName: 'Mine', id, providerId: 'bedrock' });
  await workspace.update(id, 'bedrock', { ...seed, editedSettings: ['extendParams'] });
  expect(await workspace.findByIdAndProvider(id, 'bedrock')).toMatchObject({
    displayName: 'Shared',
    settings: { extendParams: ['disableContextCaching'] },
  });
});

it('allows a deliberate rename alongside a duration change', async () => {
  await workspace.create({ displayName: 'Mine', id, providerId: 'bedrock' });
  await workspace.update(id, 'bedrock', { ...seed, cacheDurationOnly: undefined });
  expect(await workspace.findByIdAndProvider(id, 'bedrock')).toMatchObject({
    displayName: 'Shared',
    settings: seed.settings,
  });
});
