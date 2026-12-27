// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'platform-agent-test-user';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

const slugOf = async (id: string) =>
  (
    await serverDB.query.agents.findFirst({
      columns: { slug: true },
      where: (t, { eq }) => eq(t.id, id),
    })
  )?.slug;

describe('AgentModel platform agent rows', () => {
  it('creates a platform row once; a second create in scope returns null', async () => {
    const model = new AgentModel(serverDB, userId);

    const first = await model.createPlatformAgent('platform:advisor', { title: 'Advisor' });
    expect(first?.slug).toBe('platform:advisor');
    expect(await model.createPlatformAgent('platform:advisor', { title: 'Advisor' })).toBeNull();
    expect(await model.resolveIdBySlug('platform:advisor')).toBe(first?.id);
  });

  it('refuses a slug that is not a platform slug', async () => {
    await expect(
      new AgentModel(serverDB, userId).createPlatformAgent('advisor', {}),
    ).rejects.toThrow();
  });

  it('never lets ordinary create input set a platform slug', async () => {
    const agent = await new AgentModel(serverDB, userId).create({
      slug: 'platform:advisor',
      title: 'Imposter',
    });
    expect(agent.slug).not.toBe('platform:advisor');
  });

  it('refuses to rename a platform row away from its slug', async () => {
    const model = new AgentModel(serverDB, userId);
    const agent = await model.createPlatformAgent('platform:advisor', { title: 'Advisor' });

    expect(await model.updateSlug(agent!.id, 'my-advisor')).toEqual({
      reason: 'builtin',
      success: false,
    });
    expect(await slugOf(agent!.id)).toBe('platform:advisor');
  });

  it('duplicates with overrides and without the source slug', async () => {
    const model = new AgentModel(serverDB, userId);
    const agent = await model.createPlatformAgent('platform:advisor', {
      systemRole: 'snapshot',
      title: 'Advisor',
    });

    const copy = await model.duplicate(agent!.id, undefined, {
      systemRole: 'resolved',
      title: 'Advisor (Copy)',
    });
    const row = await serverDB.query.agents.findFirst({
      where: (t, { eq }) => eq(t.id, copy!.agentId),
    });

    expect(row).toMatchObject({ systemRole: 'resolved', title: 'Advisor (Copy)' });
    expect(row?.slug).not.toBe('platform:advisor');
  });

  it('reads the slug and model selection in one narrow query', async () => {
    await serverDB
      .insert(agents)
      .values({ id: 'agt-x', model: 'm', provider: 'p', slug: 'platform:x', userId });

    expect(await new AgentModel(serverDB, userId).getSlugAndModelById('agt-x')).toEqual({
      model: 'm',
      provider: 'p',
      slug: 'platform:x',
    });
    expect(await new AgentModel(serverDB, 'other-user').getSlugAndModelById('agt-x')).toBe(
      undefined,
    );
  });
});
