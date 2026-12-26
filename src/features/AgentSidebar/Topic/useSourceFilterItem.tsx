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
import {
  SIDEBAR_TOPIC_SOURCES,
  type SidebarTopicSource,
  withoutChannelSource,
} from '@/const/topic';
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
 * Multi-select, stored on the agent. At least one source stays picked.
 * `channel` is offered only where channels are on.
 */
export const useSourceFilterItem = (): (() => DropdownItem) => {
  const { t } = useTranslation('topic');
  const { sources: storedSources, updateSources } = useAgentTopicSources();
  const channelsEnabled = useChannelsEnabled();

  return useCallback(() => {
    const options = channelsEnabled
      ? SIDEBAR_TOPIC_SOURCES
      : withoutChannelSource(SIDEBAR_TOPIC_SOURCES);
    const sources = channelsEnabled ? storedSources : withoutChannelSource(storedSources);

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
          // Keep at least one source, so the list never empties by accident.
          disabled: selected && sources.length === 1,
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
