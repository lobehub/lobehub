import type { DropdownItem } from '@lobehub/ui';
import { Icon } from '@lobehub/ui';
import type { LucideIcon } from 'lucide-react';
import {
  Bot,
  Braces,
  Hash,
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
import { isTopicListSource, SIDEBAR_TOPIC_SOURCES, type SidebarTopicSource } from '@/const/topic';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';

import { useAgentTopicSources } from './hooks/useAgentTopicSources';

const SOURCE_ICON: Record<SidebarTopicSource, LucideIcon> = {
  api: Braces,
  bot: Bot,
  channel: Hash,
  chat: MessageCircle,
  eval: TestTubeIcon,
  task: ListTodoIcon,
  webhook: Webhook,
};

/**
 * "Source" submenu for the agent topic filter menu: which triggers (chat,
 * channel, bot, webhook, API, task, eval) the active agent's sidebar lists.
 * Multi-select, stored on the agent. At least one topic-list source stays
<<<<<<< HEAD
 * picked; `channel` only appends Channel groups after the list, so it never
=======
 * picked; `channel` only adds the Channel conversations section, so it never
>>>>>>> origin/main
 * counts as that last one. `channel` is offered only where channels are on.
 */
export const useSourceFilterItem = (): (() => DropdownItem) => {
  const { t } = useTranslation('topic');
  const { sources: storedSources, updateSources } = useAgentTopicSources();
  const channelsEnabled = useChannelsEnabled();

  return useCallback(() => {
    const options = channelsEnabled
      ? SIDEBAR_TOPIC_SOURCES
      : SIDEBAR_TOPIC_SOURCES.filter((source) => source !== 'channel');
    const sources = storedSources.filter((source) => options.includes(source));
    const listSourceCount = sources.filter(isTopicListSource).length;

    const labelOf = (source: SidebarTopicSource) =>
      t(`management.filters.trigger.${source}` as any) as string;
    const value =
      sources.length <= 2
        ? sources.map(labelOf).join(' / ')
        : t('filter.sourceCount', { count: sources.length });

    return {
      children: options.map((source) => {
        const selected = sources.includes(source);
        return {
          // Keep at least one topic-list source, so the list never empties by accident.
          disabled: selected && isTopicListSource(source) && listSourceCount === 1,
          extra: selected ? <Icon icon={LucideCheck} size={ICON_SIZE.sm} /> : undefined,
          icon: <Icon icon={SOURCE_ICON[source]} size={ICON_SIZE.sm} />,
          key: `source-${source}`,
          label: labelOf(source),
          onClick: () => {
            // Rebuild from the stored selection so a hidden `channel` pick survives.
            const next = selected
              ? storedSources.filter((item) => item !== source)
              : SIDEBAR_TOPIC_SOURCES.filter(
                  (item) => item === source || storedSources.includes(item),
                );
            void updateSources(next);
          },
        };
      }),
      icon: RadioTowerIcon,
      key: 'filter-source',
      label: t('filter.bySource', { value }),
      type: 'submenu' as const,
    };
  }, [channelsEnabled, storedSources, updateSources, t]);
};
