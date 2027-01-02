import { type DropdownMenuCheckboxItem } from '@lobehub/ui';
import { ActionIcon, DropdownMenu, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { Clock3Icon, PlusIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import NavHeader from '@/features/NavHeader';
import { useFetchAgentChatTopics } from '@/hooks/useFetchChatTopics';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/slices/topic/selectors';
import { useHeaderActionSize } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  time: {
    marginInlineStart: '6px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  title: {
    overflow: 'hidden',
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface TopicSelectorProps {
  agentId: string;
  disabled?: boolean;
}

const TopicSelector = memo<TopicSelectorProps>(({ agentId, disabled }) => {
  const { t } = useTranslation('topic');
  const headerActionSmallSize = useHeaderActionSize(true);

  // Fetch topics for the agent builder
  useFetchAgentChatTopics(agentId);

  const [activeTopicId, switchTopic, listedTopics] = useChatStore((s) => [
    s.activeTopicId,
    s.switchTopic,
    topicSelectors.getTopicsByAgentId(agentId)(s),
  ]);
  // Channel runs share this list but belong to their Channel, not to this panel.
  const topics = useMemo(() => listedTopics?.filter((topic) => !topic.channelRun), [listedTopics]);

  // Find active topic from the agent's topics list directly
  const activeTopic = useMemo(
    () => topics?.find((topic) => topic.id === activeTopicId),
    [topics, activeTopicId],
  );

  const items = useMemo<DropdownMenuCheckboxItem[]>(
    () =>
      (topics || []).map((topic) => {
        const displayTime =
          dayjs().diff(dayjs(topic.updatedAt), 'd') < 7
            ? dayjs(topic.updatedAt).fromNow()
            : dayjs(topic.updatedAt).format('YYYY-MM-DD');

        return {
          checked: topic.id === activeTopicId,
          closeOnClick: true,
          key: topic.id,
          label: (
            <Flexbox horizontal align="center" gap={4} justify="space-between" width="100%">
              <span {...stylex.props(styles.title)}>{topic.title}</span>
              <span {...stylex.props(styles.time)}>{displayTime}</span>
            </Flexbox>
          ),
          onCheckedChange: (checked) => {
            if (disabled) return;
            if (checked) {
              switchTopic(topic.id);
            }
          },
          type: 'checkbox',
        };
      }),
    [topics, switchTopic, activeTopicId],
  );
  const isEmpty = !topics || topics.length === 0;

  return (
    <NavHeader
      showTogglePanelButton={false}
      styles={{ right: { flex: 'none' } }}
      left={
        activeTopic?.title ? (
          <span {...stylex.props(styles.title)} title={activeTopic.title}>
            {activeTopic.title}
          </span>
        ) : undefined
      }
      right={
        <>
          <ActionIcon
            disabled={disabled}
            icon={PlusIcon}
            size={headerActionSmallSize}
            title={t('actions.addNewTopic')}
            onClick={() => {
              if (disabled) return;

              switchTopic();
            }}
          />
          <DropdownMenu
            items={items}
            placement="bottomRight"
            popupProps={{ style: { maxHeight: 400, minWidth: 280, overflowY: 'auto' } }}
            triggerProps={{ disabled: disabled || isEmpty }}
          >
            <ActionIcon
              disabled={disabled || isEmpty}
              icon={Clock3Icon}
              size={headerActionSmallSize}
            />
          </DropdownMenu>
        </>
      }
    />
  );
});

TopicSelector.displayName = 'TopicSelector';

export default TopicSelector;
