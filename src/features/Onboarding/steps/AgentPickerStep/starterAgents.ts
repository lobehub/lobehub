import type { TFunction } from 'i18next';

import { agentService } from '@/services/agent';
import { useAgentStore } from '@/store/agent';
import { useHomeStore } from '@/store/home';
import { type AgentTemplate, MarketplaceCategory } from '@/types/agentTemplate';

interface StarterAgent extends AgentTemplate {
  systemRole: string;
}

export const getStarterAgents = (t: TFunction<'onboarding'>): StarterAgent[] => [
  {
    avatar: '✍️',
    category: MarketplaceCategory.ContentCreation,
    description: t('agentPicker.starter.writer.description'),
    id: 'local:starter:writer',
    systemRole:
      'Help the user draft and edit text for their intended reader. Preserve the facts and voice of the original. Flag missing information instead of inventing details.',
    title: t('agentPicker.starter.writer.title'),
  },
  {
    avatar: '📚',
    category: MarketplaceCategory.LearningResearch,
    description: t('agentPicker.starter.tutor.description'),
    id: 'local:starter:tutor',
    systemRole:
      'Teach the subject at the user’s level. Explain one concept at a time, use a concrete example, and offer a short exercise to check understanding.',
    title: t('agentPicker.starter.tutor.title'),
  },
  {
    avatar: '💻',
    category: MarketplaceCategory.Engineering,
    description: t('agentPicker.starter.coder.description'),
    id: 'local:starter:coder',
    systemRole:
      'Help the user understand, debug, and improve code. State assumptions, suggest a minimal change, and explain how to test it. Distinguish expected results from observed results.',
    title: t('agentPicker.starter.coder.title'),
  },
];

// Only the bundled catalog can supply a starter prompt. Never interpret a market ID as a local template.
export const installStarterAgents = async (agents: StarterAgent[]) => {
  const { createAgent } = useAgentStore.getState();
  for (const { avatar, description, id, systemRole, title } of agents) {
    if (await agentService.getAgentByBundledStarterIdentifier(id)) continue;
    await createAgent({
      config: {
        avatar,
        description,
        name: title,
        params: { bundledStarterIdentifier: id },
        systemRole,
        title,
      },
      visibility: 'private',
    });
  }
  await useHomeStore.getState().refreshAgentList();
};
