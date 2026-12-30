'use client';

import { Button, Flexbox, Icon, Input, Popover, Spin, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, ChevronDownIcon, HashIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { pickerStyles as styles } from './pickerStyles';
import { type DeliveryTargetChannel, isChannelFullyTaken } from './routeTarget';

/** Past this many Channels the list gets a search box; a short list is scanned faster than typed. */
const SEARCH_THRESHOLD = 7;

export interface RouteChannelOption {
  id: string;
  /** Null: a Channel the viewer is not in, so its name is not theirs to read. */
  title: string | null;
}

interface ChannelPickerProps {
  channels: DeliveryTargetChannel[];
  error?: unknown;
  /** Mark the field as missing its answer. */
  invalid?: boolean;
  loading?: boolean;
  onChange: (channel: RouteChannelOption) => void;
  onRetry: () => void;
  /** Route targets already claimed by other routes of this webhook. */
  taken: ReadonlySet<string>;
  value?: RouteChannelOption;
}

/**
 * Which Channel a route posts to: one of the server-resolved group Channels this agent is a member
 * of. A Channel whose timeline and threads are all already claimed stays listed but disabled, with
 * the reason beside it, so nobody wonders where it went.
 */
const ChannelPicker = ({
  channels,
  error,
  invalid,
  loading,
  onChange,
  onRetry,
  taken,
  value,
}: ChannelPickerProps) => {
  const { t } = useTranslation('agent');
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const titleOf = (title: string | null | undefined) =>
    title?.trim() || t('webhook.route.target.untitledChannel');

  const query = keyword.trim().toLowerCase();
  const shown = query
    ? channels.filter((channel) => titleOf(channel.title).toLowerCase().includes(query))
    : channels;

  const pick = (channel: DeliveryTargetChannel) => {
    onChange({ id: channel.channelId, title: titleOf(channel.title) });
    setOpen(false);
    setKeyword('');
  };

  const row = (channel: DeliveryTargetChannel) => {
    const disabled = isChannelFullyTaken(channel, taken);
    const selected = value?.id === channel.channelId;
    return (
      <button
        disabled={disabled}
        key={channel.channelId}
        title={disabled ? t('webhook.route.form.taken.route') : undefined}
        type={'button'}
        {...stylex.props(styles.item, disabled && styles.itemDisabled)}
        onClick={() => pick(channel)}
      >
        <Icon icon={HashIcon} size={ICON_SIZE.sm} />
        <Flexbox gap={2} {...stylex.props(styles.itemText)}>
          <Text ellipsis type={disabled ? 'secondary' : undefined}>
            {titleOf(channel.title)}
          </Text>
          {disabled && (
            <span {...stylex.props(styles.muted)}>{t('webhook.route.form.taken.route')}</span>
          )}
        </Flexbox>
        {selected && <Icon icon={CheckIcon} size={ICON_SIZE.sm} />}
      </button>
    );
  };

  const content = (
    <Flexbox gap={8} {...stylex.props(styles.popup)}>
      {channels.length > SEARCH_THRESHOLD && (
        <Input
          allowClear
          aria-label={t('webhook.route.form.channel.search')}
          placeholder={t('webhook.route.form.channel.search')}
          prefix={<Icon icon={SearchIcon} size={ICON_SIZE.sm} />}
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
        {!loading && !error && channels.length > 0 && shown.length === 0 && (
          <Text style={{ paddingBlock: 12, textAlign: 'center' }} type={'secondary'}>
            {t('webhook.route.form.channel.noMatch')}
          </Text>
        )}
        {/* Every Channel listed is greyed out: say what would make one pickable. */}
        {!query &&
          channels.length > 0 &&
          channels.every((channel) => isChannelFullyTaken(channel, taken)) && (
            <Text style={{ fontSize: 12, paddingBlock: 8, paddingInline: 8 }} type={'secondary'}>
              {t('webhook.route.form.channel.allTaken')}
            </Text>
          )}
        {!loading && !error && channels.length === 0 && (
          <Text style={{ paddingBlock: 12, paddingInline: 8 }} type={'secondary'}>
            {t('webhook.route.form.channel.none')}
          </Text>
        )}
        {!!error && channels.length === 0 && (
          <Flexbox align={'center'} gap={8} paddingBlock={12}>
            <Text type={'danger'}>{t('webhook.route.form.channel.loadFailed')}</Text>
            <Button onClick={onRetry}>{t('webhook.route.form.channel.retry')}</Button>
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
        <Icon icon={ChevronDownIcon} size={ICON_SIZE.sm} />
      </button>
    </Popover>
  );
};

export default ChannelPicker;
