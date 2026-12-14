import { promptExpertise } from '@lobechat/prompts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildHeteroExpertiseContext,
  HETERO_EXPERTISE_MAX_BYTES,
  renderExpertiseWithinBudget,
} from './expertiseContext';

const mocks = vi.hoisted(() => ({
  ExpertiseModel: vi.fn(),
  getUserPreference: vi.fn(),
  listDomainsForAgent: vi.fn(),
  listLessons: vi.fn(),
  UserModel: vi.fn(),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: mocks.UserModel,
}));

vi.mock('@/database/models/expertise', () => ({
  ExpertiseModel: mocks.ExpertiseModel,
}));

const deps = { db: {} as any, userId: 'user-1', workspaceId: 'ws-1' };

const domain = {
  canonEntries: [],
  domainFilter: 'Release notes for end users',
  flow: [],
  id: 'epd_1',
  outOfScope: null,
  slug: 'release-notes',
  title: 'Release notes',
};

const lesson = {
  code: 'P-01',
  id: 'lesson-1',
  layer: null,
  polarity: 'rule' as const,
  sections: [{ body: 'Lead with what changed for the user.', key: 'rule' as const }],
  title: 'Lead with the user-visible change',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.UserModel.mockImplementation(function () {
    return { getUserPreference: mocks.getUserPreference };
  });
  mocks.ExpertiseModel.mockImplementation(function () {
    return { listDomainsForAgent: mocks.listDomainsForAgent, listLessons: mocks.listLessons };
  });
  mocks.getUserPreference.mockResolvedValue({ lab: { enableSelfLearning: true } });
  mocks.listDomainsForAgent.mockResolvedValue([{ domain }]);
  mocks.listLessons.mockResolvedValue([lesson]);
});

describe('buildHeteroExpertiseContext', () => {
  it('renders the agent’s mounted expertise when Self-evolving is on', async () => {
    const context = await buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' });

    expect(mocks.ExpertiseModel).toHaveBeenCalledWith(deps.db, 'user-1', 'ws-1');
    expect(mocks.listDomainsForAgent).toHaveBeenCalledWith('agt-1');
    expect(mocks.listLessons).toHaveBeenCalledWith('epd_1');
    expect(context).toContain('<expertise>');
    expect(context).toContain('<domain id="release-notes" name="Release notes">');
    expect(context).toContain('P-01');
    expect(context).toContain('Lead with what changed for the user.');
  });

  it('injects nothing while Self-evolving is off', async () => {
    mocks.getUserPreference.mockResolvedValue({ lab: {} });

    const context = await buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' });

    expect(context).toBeUndefined();
    expect(mocks.listDomainsForAgent).not.toHaveBeenCalled();
  });

  it('injects nothing when the agent has no expertise mounted', async () => {
    mocks.listDomainsForAgent.mockResolvedValue([]);

    await expect(
      buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' }),
    ).resolves.toBeUndefined();
  });

  it('leaves an eval attempt without the owner’s learned expertise', async () => {
    const context = await buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'eval' });

    expect(context).toBeUndefined();
    expect(mocks.getUserPreference).not.toHaveBeenCalled();
  });

  it('gives a share visitor the expertise only when the share allows reading memory', async () => {
    const denied = await buildHeteroExpertiseContext(deps, {
      agentId: 'agt-1',
      shareGate: { shareConfig: { allowReadMemory: false } as any },
      trigger: 'chat',
    });
    const allowed = await buildHeteroExpertiseContext(deps, {
      agentId: 'agt-1',
      shareGate: { shareConfig: { allowReadMemory: true } as any },
      trigger: 'chat',
    });

    expect(denied).toBeUndefined();
    expect(allowed).toContain('<expertise>');
  });

  it('leaves the turn without the block when a read fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listLessons.mockRejectedValue(new Error('db down'));

    await expect(
      buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' }),
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

describe('renderExpertiseWithinBudget', () => {
  const makeLesson = (code: string, hitCount: number, body = 'x'.repeat(200)) => ({
    code,
    hitCount,
    layer: null,
    polarity: 'rule' as const,
    sections: [{ body, key: 'rule' as const }],
    title: `Lesson ${code}`,
  });
  const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

  it('keeps every lesson when they fit', () => {
    const domains = [{ ...domain, lessons: [makeLesson('P-01', 3), makeLesson('P-02', 0)] }];

    expect(renderExpertiseWithinBudget(domains, 64 * 1024)).toEqual({
      content: promptExpertise(domains),
      omitted: 0,
    });
  });

  it('leaves out the least-applied lessons first, keeping each domain in its own order', () => {
    const other = { ...domain, id: 'epd_2', slug: 'reviews', title: 'Reviews' };
    const domains = [
      { ...domain, lessons: [makeLesson('P-01', 9), makeLesson('P-02', 1)] },
      { ...other, lessons: [makeLesson('R-01', 5), makeLesson('R-02', 0)] },
    ];
    const full = bytes(promptExpertise(domains));

    // Room for everything but about one lesson.
    const result = renderExpertiseWithinBudget(domains, full - 150)!;

    expect(bytes(result.content)).toBeLessThanOrEqual(full - 150);
    expect(result.omitted).toBe(1);
    expect(result.content).not.toContain('R-02');
    expect(result.content).toContain('P-01');
    expect(result.content).toContain('P-02');
    expect(result.content).toContain('R-01');
    expect(result.content).toContain('1 less-applied lessons are left out');
    expect(result.content.endsWith('</expertise>')).toBe(true);
  });

  it('gives up when not even the domains fit', () => {
    const domains = [{ ...domain, lessons: [makeLesson('P-01', 1)] }];

    expect(renderExpertiseWithinBudget(domains, 50)).toBeUndefined();
  });

  it('cuts the largest measured lesson base to the payload budget', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // About the largest mounted base: ~300 lessons, ~235 KB of mostly CJK text.
    const lessons = Array.from({ length: 300 }, (_, index) =>
      makeLesson(`P-${index}`, 300 - index, '规则正文'.repeat(65)),
    );
    mocks.listLessons.mockResolvedValue(lessons);

    const context = (await buildHeteroExpertiseContext(deps, {
      agentId: 'agt-1',
      trigger: 'chat',
    }))!;

    expect(bytes(context)).toBeLessThanOrEqual(HETERO_EXPERTISE_MAX_BYTES);
    expect(context).toContain('### P-0 ·');
    expect(context).not.toContain('### P-299 ·');
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });
});
