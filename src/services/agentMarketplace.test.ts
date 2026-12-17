import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MarketplaceCategory } from '@/types/agentTemplate';

import { fetchOnboardingAgentTemplates, normalizeAgentTemplate } from './agentMarketplace';

const mocks = vi.hoisted(() => ({
  getOnboardingFull: vi.fn(),
}));

vi.mock('i18next', () => ({
  default: {
    language: 'en-US',
    resolvedLanguage: 'zh',
  },
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    market: {
      agent: {
        getOnboardingFull: {
          query: mocks.getOnboardingFull,
        },
      },
    },
  },
}));

describe('fetchOnboardingAgentTemplates', () => {
  beforeEach(() => {
    mocks.getOnboardingFull.mockReset();
  });

  it('requests onboarding marketplace templates with the normalized current locale', async () => {
    const signal = new AbortController().signal;
    mocks.getOnboardingFull.mockResolvedValue({
      engineering: [
        {
          description: 'Helps with code',
          identifier: 'agent-template-engineer',
          name: 'Engineer',
        },
      ],
    });

    const result = await fetchOnboardingAgentTemplates({ signal });

    expect(mocks.getOnboardingFull).toHaveBeenCalledWith({ locale: 'zh-CN' }, { signal });
    expect(result).toEqual([
      {
        category: 'engineering',
        description: 'Helps with code',
        id: 'agent-template-engineer',
        title: 'Engineer',
      },
    ]);
  });
});

describe('normalizeAgentTemplate', () => {
  it('keeps the author name, add count and skill count when the API has them', () => {
    expect(
      normalizeAgentTemplate(
        {
          author: { name: 'LobeHub' },
          forkCount: 12,
          identifier: 'agent-template-release-manager',
          name: 'Release Manager',
          pluginCount: 2,
        },
        'product-management',
      ),
    ).toMatchObject({ author: 'LobeHub', forkCount: 12, pluginCount: 2 });
  });

  it('maps an onboarding-full item using the outer category key', () => {
    const result = normalizeAgentTemplate(
      {
        avatar: 'https://example.com/avatar.webp',
        description: 'A senior code reviewer.',
        identifier: 'agent-template-code-reviewer',
        name: 'Code Reviewer',
      },
      'engineering',
    );

    expect(result).toEqual({
      avatar: 'https://example.com/avatar.webp',
      category: MarketplaceCategory.Engineering,
      description: 'A senior code reviewer.',
      id: 'agent-template-code-reviewer',
      title: 'Code Reviewer',
    });
  });

  it('returns undefined when the outer category is not in the enum', () => {
    expect(
      normalizeAgentTemplate(
        { identifier: 'agent-template-mystery', name: 'Mystery' },
        'unknown-bucket',
      ),
    ).toBeUndefined();
  });

  it('returns undefined when identifier or name is missing', () => {
    expect(
      normalizeAgentTemplate({ identifier: 'x' }, MarketplaceCategory.Engineering),
    ).toBeUndefined();
    expect(normalizeAgentTemplate({ name: 'X' }, MarketplaceCategory.Engineering)).toBeUndefined();
  });
});
