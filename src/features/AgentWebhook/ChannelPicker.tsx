'use client';

import type { ChannelListItem } from '@lobechat/types';
import { Button, Flexbox, Icon, Input, Popover, Spin, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, ChevronDownIcon, HashIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useChannelList } from '@/business/client/channel/useChannelList';

import { pickerStyles as styles } from './pickerStyles';
import { routableChannels, type RouteTargetTaken } from './routeTarget';

/** Past this many Channels the list gets a search box; a short list is scanned faster than typed. */
const SEARCH_THRESHOLD = 7;

export interface RouteChannelOption {
  id: string;
  /** Null: a Channel the viewer is not in, so its name is not theirs to read. */
  title: string | null;
}

interface ChannelPickerProps {
  agentId: string;
  /** Mark the field as missing its answer. */
  invalid?: boolean;
  onChange: (channel: RouteChannelOption) => void;
  /** Channels this webhook already posts to, which cannot take another route. */
  taken: Map<string, RouteTargetTaken>;
  value?: RouteChannelOption;
}

/**
 * Which Channel a route posts to: one of the Channels the agent is in. A Channel the webhook
 * already posts to stays listed but cannot be picked, with the reason beside it, so nobody
 * wonders where it went.
 */
const ChannelPicker = ({ agentId, invalid, onChange, taken, value }: ChannelPickerProps) => {
  const { t } = useTranslation('agent');
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  // Read from the first render, not on open, so the list is there when the picker opens.
  const { channels, error, refresh } = useChannelList(true);
  const options = routableChannels(channels, agentId);
  const loading = channels === undefined && !error;
  const titleOf = (title: string | null | undefined) =>
    title?.trim() || t('webhook.route.target.untitledChannel');

  const query = keyword.trim().toLowerCase();
  const shown = query
    ? options.filter((channel) => titleOf(channel.displayTitle).toLowerCase().includes(query))
    : options;

  const pick = (channel: ChannelListItem) => {
    onChange({ id: channel.id, title: titleOf(channel.displayTitle) });
    setOpen(false);
    setKeyword('');
  };

  const row = (channel: ChannelListItem) => {
    const reason = taken.get(channel.id);
    const selected = value?.id === channel.id;
    return (
      <button
        disabled={!!reason}
        key={channel.id}
        title={reason ? t(`webhook.route.form.taken.${reason}`) : undefined}
        type={'button'}
        {...stylex.props(styles.item, !!reason && styles.itemDisabled)}
        onClick={() => pick(channel)}
      >
        <Icon icon={HashIcon} size={14} />
        <Flexbox gap={2} {...stylex.props(styles.itemText)}>
          <Text ellipsis type={reason ? 'secondary' : undefined}>
            {titleOf(channel.displayTitle)}
          </Text>
          {reason && (
            <span {...stylex.props(styles.muted)}>{t(`webhook.route.form.taken.${reason}`)}</span>
          )}
        </Flexbox>
        {selected && <Icon icon={CheckIcon} size={14} />}
      </button>
    );
  };

  const content = (
    <Flexbox gap={8} {...stylex.props(styles.popup)}>
      {options.length > SEARCH_THRESHOLD && (
        <Input
          allowClear
          aria-label={t('webhook.route.form.channel.search')}
          placeholder={t('webhook.route.form.channel.search')}
          prefix={<Icon icon={SearchIcon} size={14} />}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
      )}
      <Flexbox gap={2} {...stylex.props(styles.list)}>
        {shown.map((channel) => row(channel))}
        {loading && (
          <Flexbox horizontal justify={'center'} paddingBlock={8}>
            <Spin size={'small'} />
          </Flexbox>
        )}
        {!loading && !error && options.length > 0 && shown.length === 0 && (
          <Text style={{ paddingBlock: 12, textAlign: 'center' }} type={'secondary'}>
            {t('webhook.route.form.channel.noMatch')}
          </Text>
        )}
        {/* Every Channel listed is greyed out: say what would make one pickable. */}
        {!query && options.length > 0 && options.every((channel) => taken.has(channel.id)) && (
          <Text style={{ fontSize: 12, paddingBlock: 8, paddingInline: 8 }} type={'secondary'}>
            {t('webhook.route.form.channel.allTaken')}
          </Text>
        )}
        {!loading && !error && options.length === 0 && (
          <Text style={{ paddingBlock: 12, paddingInline: 8 }} type={'secondary'}>
            {t('webhook.route.form.channel.none')}
          </Text>
        )}
        {!!error && options.length === 0 && (
          <Flexbox align={'center'} gap={8} paddingBlock={12}>
            <Text type={'danger'}>{t('webhook.route.form.channel.loadFailed')}</Text>
            <Button size={'small'} onClick={() => void refresh()}>
              {t('webhook.route.form.channel.retry')}
            </Button>
          </Flexbox>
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
      <button
        aria-invalid={invalid || undefined}
        type={'button'}
        {...stylex.props(styles.trigger, invalid && styles.triggerInvalid)}
      >
        <Text ellipsis style={{ flex: 1, minWidth: 0 }} type={value ? undefined : 'secondary'}>
          {value
            ? (value.title ?? t('webhook.route.target.hidden'))
            : t('webhook.route.form.channel.placeholder')}
        </Text>
        <Icon icon={ChevronDownIcon} size={14} />
      </button>
    </Popover>
  );
};

export default ChannelPicker;
