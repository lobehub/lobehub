'use client';

import { Flexbox, Icon, Input, Popover, Spin, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { CheckIcon, ChevronDownIcon, SearchIcon } from 'lucide-react';
import { memo, type UIEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { pickerStyles as styles } from './pickerStyles';
import { useWebhookTopics, type WebhookTopicOption } from './useWebhookTopics';

/** Scrolling within this distance of the end loads the next page. */
const LOAD_MORE_THRESHOLD = 48;

interface TopicPickerProps {
  agentId: string;
  onChange: (topic: WebhookTopicOption | undefined) => void;
  /** The picked topic; undefined: the webhook keeps a topic of its own. */
  value?: WebhookTopicOption;
}

/**
 * Which topic a `reuse` webhook continues: one of the caller's topics of this agent, found by
 * searching or by scrolling a list that loads as it goes, or a topic of the webhook's own.
 */
const TopicPicker = memo<TopicPickerProps>(({ agentId, onChange, value }) => {
  const { t } = useTranslation('agent');
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const { error, loading, loadMore, loadingMore, topics } = useWebhookTopics(
    agentId,
    keyword,
    open,
  );
  const titleOf = (topic: WebhookTopicOption) => topic.title?.trim() || t('webhook.topic.untitled');

  const pick = (topic: WebhookTopicOption | undefined) => {
    onChange(topic);
    setOpen(false);
  };
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    if (node.scrollHeight - node.scrollTop - node.clientHeight < LOAD_MORE_THRESHOLD) loadMore();
  };

  const row = (topic: WebhookTopicOption | undefined) => {
    const selected = topic ? value?.id === topic.id : !value;
    return (
      <button
        key={topic?.id ?? 'own'}
        type={'button'}
        {...stylex.props(styles.item)}
        onClick={() => pick(topic)}
      >
        <Flexbox gap={2} {...stylex.props(styles.itemText)}>
          <Text ellipsis>{topic ? titleOf(topic) : t('webhook.topic.own')}</Text>
          <span {...stylex.props(styles.muted)}>
            {topic
              ? topic.updatedAt && dayjs(topic.updatedAt).format('YYYY-MM-DD HH:mm')
              : t('webhook.topic.ownHint')}
          </span>
        </Flexbox>
        {selected && <Icon icon={CheckIcon} />}
      </button>
    );
  };

  const content = (
    <Flexbox gap={8} {...stylex.props(styles.popup)}>
      <Input
        allowClear
        aria-label={t('webhook.topic.searchPlaceholder')}
        placeholder={t('webhook.topic.searchPlaceholder')}
        prefix={<Icon icon={SearchIcon} size={ICON_SIZE.sm} />}
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
      />
      <Flexbox gap={2} {...stylex.props(styles.list)} onScroll={onScroll}>
        {!keyword.trim() && row(undefined)}
        {topics.map((topic) => row(topic))}
        {(loading || loadingMore) && (
          <Flexbox horizontal justify={'center'} paddingBlock={8}>
            <Spin size={'small'} />
          </Flexbox>
        )}
        {!loading && !error && topics.length === 0 && keyword.trim() && (
          <Text style={{ paddingBlock: 12, textAlign: 'center' }} type={'secondary'}>
            {t('webhook.topic.empty')}
          </Text>
        )}
        {error && (
          <Text style={{ paddingBlock: 12, textAlign: 'center' }} type={'danger'}>
            {t('webhook.topic.loadFailed')}
          </Text>
        )}
      </Flexbox>
    </Flexbox>
  );

  return (
    <Popover
      arrow={false}
      content={content}
      open={open}
      placement={'bottomLeft'}
      onOpenChange={setOpen}
    >
      <button type={'button'} {...stylex.props(styles.trigger)}>
        <Text ellipsis style={{ flex: 1, minWidth: 0 }}>
          {value ? titleOf(value) : t('webhook.topic.own')}
        </Text>
        <Icon icon={ChevronDownIcon} />
      </button>
    </Popover>
  );
});

TopicPicker.displayName = 'AgentWebhookTopicPicker';

export default TopicPicker;
