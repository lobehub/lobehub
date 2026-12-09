import type { DropdownItem } from '@lobehub/ui';
import { Icon } from '@lobehub/ui';
import type { LucideIcon } from 'lucide-react';
import {
  Bot,
  Braces,
  HashIcon,
  ListTodoIcon,
  LucideCheck,
  MessageCircle,
  RadioTowerIcon,
  TestTubeIcon,
  Webhook,
} from 'lucide-react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { SIDEBAR_TOPIC_SOURCES, type SidebarTopicSource } from '@/const/topic';

import { useAgentTopicSources } from './hooks/useAgentTopicSources';

const SOURCE_ICON: Record<SidebarTopicSource, LucideIcon> = {
  api: Braces,
  bot: Bot,
  channel: HashIcon,
  chat: MessageCircle,
  eval: TestTubeIcon,
  task: ListTodoIcon,
  webhook: Webhook,
};

/**
 * "Source" submenu for the agent topic filter menu: which triggers (chat, bot,
 * channel, webhook, API, task, eval) the active agent's sidebar lists. Multi-select,
 * stored on the agent; at least one source stays picked.
 */
export const useSourceFilterItem = (): (() => DropdownItem) => {
  const { t } = useTranslation('topic');
  const { sources, updateSources } = useAgentTopicSources();

  return useCallback(() => {
    const labelOf = (source: SidebarTopicSource) =>
      t(`management.filters.trigger.${source}` as any) as string;
    const value =
      sources.length <= 2
        ? sources.map(labelOf).join(' / ')
        : t('filter.sourceCount', { count: sources.length });

    return {
      children: SIDEBAR_TOPIC_SOURCES.map((source) => {
        const selected = sources.includes(source);
        return {
          // Keep at least one source, so the list never empties by accident.
          disabled: selected && sources.length === 1,
          extra: selected ? <Icon icon={LucideCheck} size={ICON_SIZE.sm} /> : undefined,
          icon: <Icon icon={SOURCE_ICON[source]} size={ICON_SIZE.sm} />,
          key: `source-${source}`,
          label: labelOf(source),
          onClick: () => {
            const next = selected
              ? sources.filter((item) => item !== source)
              : SIDEBAR_TOPIC_SOURCES.filter((item) => item === source || sources.includes(item));
            void updateSources(next);
          },
        };
      }),
      icon: RadioTowerIcon,
      key: 'filter-source',
      label: t('filter.bySource', { value }),
      type: 'submenu' as const,
    };
  }, [sources, updateSources, t]);
};
