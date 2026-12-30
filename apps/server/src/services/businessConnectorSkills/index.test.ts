import { beforeEach, describe, expect, it, vi } from 'vitest';

const business = vi.hoisted(() => ({ module: {} as Record<string, unknown> }));

vi.mock('@/business/server/connectorSkills', () => ({
  get businessConnectorSkills() {
    return business.module.businessConnectorSkills;
  },
  get listBusinessSkillManifests() {
    return business.module.listBusinessSkillManifests;
  },
  get loadBusinessConnectorSkills() {
    return business.module.loadBusinessConnectorSkills;
  },
}));

const { listBusinessSkillManifests, loadBusinessConnectorSkills } = await import('./index');

const skill = { content: 'c', description: 'd', identifier: 'x', name: 'x', source: 'builtin' };

beforeEach(() => {
  business.module = {};
});

describe('loadBusinessConnectorSkills', () => {
  it('uses the async loader when the business build has one', async () => {
    business.module.loadBusinessConnectorSkills = vi.fn().mockResolvedValue([skill]);
    expect(await loadBusinessConnectorSkills()).toEqual([skill]);
  });

  it('falls back to the static array of an older business build', async () => {
    business.module.businessConnectorSkills = [skill];
    expect(await loadBusinessConnectorSkills()).toEqual([skill]);
  });

  it('returns no skills when the build exports neither', async () => {
    expect(await loadBusinessConnectorSkills()).toEqual([]);
  });
});

describe('listBusinessSkillManifests', () => {
  it('returns what the business build lists, and nothing from one without the export', async () => {
    expect(await listBusinessSkillManifests()).toEqual([]);

    const { content: _content, ...manifest } = skill;
    business.module.listBusinessSkillManifests = vi.fn().mockResolvedValue([manifest]);
    expect(await listBusinessSkillManifests()).toEqual([manifest]);
  });
});
