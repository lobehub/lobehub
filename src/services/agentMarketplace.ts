import i18next from 'i18next';

import { lambdaClient } from '@/libs/trpc/client';
import { normalizeLocale } from '@/locales/resources';
import {
  type AgentTemplate,
  MARKETPLACE_CATEGORY_VALUES,
  type MarketplaceCategory,
  type RawAgentTemplate,
} from '@/types/agentTemplate';

const MARKETPLACE_CATEGORY_SET = new Set<string>(MARKETPLACE_CATEGORY_VALUES);

export const normalizeAgentTemplate = (
  item: RawAgentTemplate,
  category: string,
): AgentTemplate | undefined => {
  if (!item.identifier || !item.name) return undefined;
  if (!MARKETPLACE_CATEGORY_SET.has(category)) return undefined;
  const author = typeof item.author === 'string' ? item.author : item.author?.name;
  return {
    ...(author ? { author } : {}),
    avatar: item.avatar,
    category: category as MarketplaceCategory,
    description: item.description,
    ...(typeof item.forkCount === 'number' ? { forkCount: item.forkCount } : {}),
    id: item.identifier,
    ...(typeof item.pluginCount === 'number' ? { pluginCount: item.pluginCount } : {}),
    title: item.name,
  };
};

export const getAgentTemplatesSWRKey = (locale?: string) =>
  `agent-marketplace/onboarding-templates/${locale ?? 'default'}`;

const resolveMarketplaceLocale = () =>
  normalizeLocale(i18next.resolvedLanguage || i18next.language || globalThis.navigator?.language);

export const fetchOnboardingAgentTemplates = async (options?: {
  signal?: AbortSignal;
}): Promise<AgentTemplate[]> => {
  const data = await lambdaClient.market.agent.getOnboardingFull.query(
    { locale: resolveMarketplaceLocale() },
    { signal: options?.signal },
  );
  if (!data || typeof data !== 'object') return [];

  const templates: AgentTemplate[] = [];
  for (const [category, items] of Object.entries(data)) {
    if (!Array.isArray(items)) continue;
    for (const item of items as RawAgentTemplate[]) {
      const normalized = normalizeAgentTemplate(item, category);
      if (normalized) templates.push(normalized);
    }
  }
  return templates;
};
