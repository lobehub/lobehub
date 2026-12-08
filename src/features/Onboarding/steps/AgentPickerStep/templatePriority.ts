import type { AgentTemplate } from '@/types/agentTemplate';

/** Moves templates of the hinted categories to the front, in hint order, keeping every template. */
export const getTemplatesByCategoryPriority = (
  templates: AgentTemplate[],
  categories: string[],
): AgentTemplate[] => {
  if (categories.length === 0) return templates;

  const priority = new Map(categories.map((category, index) => [category, index]));

  return [...templates].sort((a, b) => {
    const aPriority = priority.get(a.category) ?? Number.MAX_SAFE_INTEGER;
    const bPriority = priority.get(b.category) ?? Number.MAX_SAFE_INTEGER;

    return aPriority - bPriority;
  });
};
