import type { DropdownItem } from '@lobehub/ui';
import { Icon } from '@lobehub/ui';
import type { LucideIcon } from 'lucide-react';
import {
  Bot,
  Braces,
  ListTodoIcon,
  LucideCheck,
  MessageCircle,
  RadioTowerIcon,
  TestTubeIcon,
  Webhook,
} from 'lucide-react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { SIDEBAR_TOPIC_SOURCES, type SidebarTopicSource } from '@/const/topic';
import { useUserStore } from '@/store/user';
import { preferenceSelectors } from '@/store/user/selectors';

const SOURCE_ICON: Record<SidebarTopicSource, LucideIcon> = {
  api: Braces,
  bot: Bot,
  chat: MessageCircle,
  eval: TestTubeIcon,
  task: ListTodoIcon,
  webhook: Webhook,
};

/**
 * "Source" submenu for the agent topic filter menu: which triggers (chat, bot,
 * webhook, API, task, eval) the sidebar lists. Multi-select, stored as a user
 * preference; at least one source stays picked.
 */
export const useSourceFilterItem = (): (() => DropdownItem) => {
  const { t } = useTranslation('topic');
  const [sources, updatePreference] = useUserStore((s) => [
    preferenceSelectors.topicSources(s),
    s.updatePreference,
  ]);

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
          extra: selected ? <Icon icon={LucideCheck} size={14} /> : undefined,
          icon: <Icon icon={SOURCE_ICON[source]} size={14} />,
          key: `source-${source}`,
          label: labelOf(source),
          onClick: () => {
            const next = selected
              ? sources.filter((item) => item !== source)
              : SIDEBAR_TOPIC_SOURCES.filter((item) => item === source || sources.includes(item));
            updatePreference({ topicSources: next });
          },
        };
      }),
      icon: RadioTowerIcon,
      key: 'filter-source',
      label: t('filter.bySource', { value }),
      type: 'submenu' as const,
    };
  }, [sources, updatePreference, t]);
};
