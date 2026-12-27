import type { LocalSkillAgentId } from '@lobechat/heterogeneous-agents/localSkillAgents';
import { LOCAL_SKILL_AGENTS } from '@lobechat/heterogeneous-agents/localSkillAgents';
import { confirmModal } from '@lobehub/ui';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useToolStore } from '@/store/tool';
import { agentSkillsSelectors } from '@/store/tool/selectors';

import { useSkillSync, useSkillSyncActions } from '../SkillSync/useSkillSync';
import { buildSkillCards, type SkillCardData } from './skillCards';
import { useAssistantModes, useSwitchAssistant } from './useAssistants';

export const localAgentName = (id: string) =>
  LOCAL_SKILL_AGENTS.find((agent) => agent.id === id)?.name ?? id;

/** Every skill of the space and this computer, with who can use it. */
export const useSkillCenter = () => {
  const { data, error, isLoading, revalidate } = useToolStore((s) => s.useFetchAgentSkills)(true);
  const sync = useSkillSync();
  const modes = useAssistantModes();

  const cards = useMemo(
    () => buildSkillCards(data ?? [], sync.snapshot, modes),
    [data, modes, sync.snapshot],
  );

  return {
    cards,
    error: data ? undefined : error,
    loading: isLoading && !data,
    /** Agents found on this computer; empty in the browser and in a workspace. */
    localAgents: sync.snapshot?.agents ?? [],
    retry: revalidate,
    sync,
  };
};

/** Two folders of one name, or one that cannot be read, have to be settled first. */
export const canSwitchAgents = ({ entry }: SkillCardData) =>
  !entry || (!entry.shadows && entry.state !== 'duplicate' && entry.state !== 'unreadable');

export const useSkillAccess = () => {
  const { t } = useTranslation('setting');
  const actions = useSkillSyncActions();
  const switchAssistant = useSwitchAssistant();

  const confirmMove = (names: string[]) =>
    new Promise<boolean>((resolve) => {
      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: t('skillCenter.move.content'),
        okText: t('skillCenter.move.ok'),
        onCancel: () => resolve(false),
        onOk: () => resolve(true),
        title: t('skillCenter.move.title', { name: names.join(', ') }),
      });
    });

  /** The library's skill for a card, uploading the folder first when it is only here. */
  const ensureUploaded = async (card: SkillCardData): Promise<string | undefined> => {
    if (card.item) return card.item.identifier;
    const dir = card.entry?.dir;
    if (!dir || !(await actions.upload({ dirs: [dir] }))) return;
    return agentSkillsSelectors
      .getAgentSkills(useToolStore.getState())
      .find(({ name }) => name === card.name)?.identifier;
  };

  return {
    ...actions,
    setAssistant: async (card: SkillCardData, assistantId: string, on: boolean) => {
      const identifier = await ensureUploaded(card);
      return !!identifier && switchAssistant(identifier, assistantId, on);
    },
    setLocalAgent: async (cards: SkillCardData[], agent: LocalSkillAgentId, on: boolean) => {
      const moving = on
        ? []
        : cards.filter(({ agents }) => agents.some(({ id, moves }) => id === agent && moves));
      if (moving.length > 0 && !(await confirmMove(moving.map(({ title }) => title)))) return false;
      return actions.switchAgents({
        agents: [agent],
        on,
        skills: cards.map(({ item, name }) => item?.id ?? name),
      });
    },
  };
};
