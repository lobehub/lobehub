// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'duplicate-name-test-user-id';
const agentModel = new AgentModel(serverDB, userId);

const duplicateOf = async (
  values: { name?: string | null; title?: string | null },
  newTitle?: string,
  overrides?: { title: string },
) => {
  const [source] = await serverDB
    .insert(agents)
    .values({ userId, ...values })
    .returning();
  const result = await agentModel.duplicate(source.id, newTitle, overrides);
  return serverDB.query.agents.findFirst({ where: eq(agents.id, result!.agentId) });
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel.duplicate naming', () => {
  it('keeps a named agent name, marked as a copy', async () => {
    const copy = await duplicateOf({ name: 'Recipe Helper', title: null });

    expect(copy?.name).toBe('Recipe Helper (Copy)');
    expect(copy?.title).toBeNull();
  });

  it('marks the name and keeps the role unchanged when both are set', async () => {
    const copy = await duplicateOf({ name: 'Garden Planner', title: 'Garden helper' });

    expect(copy?.name).toBe('Garden Planner (Copy)');
    expect(copy?.title).toBe('Garden helper');
  });

  it('still marks the title of an agent without a name', async () => {
    const copy = await duplicateOf({ name: null, title: 'Original Agent' });

    expect(copy?.name).toBeNull();
    expect(copy?.title).toBe('Original Agent (Copy)');
  });

  it('falls back to Copy when neither field has a label', async () => {
    const copy = await duplicateOf({ name: '  ', title: null });

    expect(copy?.name).toBeNull();
    expect(copy?.title).toBe('Copy');
  });

  it('keeps an explicit title visible to API clients', async () => {
    const copy = await duplicateOf({ name: 'Recipe Helper', title: 'Cook' }, 'Recipe Helper 2');

    expect(copy?.title).toBe('Recipe Helper 2');
    expect(copy?.name).toBeNull();
  });

  it('does not mask a platform title override with the source name', async () => {
    const copy = await duplicateOf({ name: 'Recipe Helper' }, undefined, { title: 'Chef (Copy)' });

    expect(copy?.title).toBe('Chef (Copy)');
    expect(copy?.name).toBeNull();
  });

  it('fits the copy marker into a full name without splitting Unicode characters', async () => {
    const copy = await duplicateOf({ name: '🌱'.repeat(255) });

    expect(copy?.name).toBe('🌱'.repeat(248) + ' (Copy)');
    expect(copy?.title).toBeNull();
  });
});
