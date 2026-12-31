'use client';

import type { InboundWebhookDeliveryTargets } from '@lobechat/types';
import { Button, Flexbox, Icon, Input, Popover, Spin, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, ChevronDownIcon, HashIcon, MessageCircleIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { pickerStyles as styles } from './pickerStyles';
import {
  type DeliveryTargetChannel,
  directChannelTargetId,
  isChannelFullyTaken,
  isDirectChannelTaken,
} from './routeTarget';

/** Past this many Channels the list gets a search box; a short list is scanned faster than typed. */
const SEARCH_THRESHOLD = 7;

export interface RouteChannelOption {
  id: string;
  /** True when this option represents the caller's 1-on-1 direct Channel with this Agent. */
  isDirect?: boolean;
  /** Null: a Channel the viewer is not in, so its name is not theirs to read. */
  title: string | null;
}

interface ChannelPickerProps {
  channels: DeliveryTargetChannel[];
  /** The caller's 1-on-1 direct Channel with this Agent, treated on par with group Channels. */
  directChannel?: InboundWebhookDeliveryTargets['directChannel'];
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
 * Which Channel a webhook posts to: the caller's direct Channel with this Agent or any active
 * group Channel this Agent is a member of. A Channel whose timeline and threads are all already
 * claimed stays listed but disabled, with the reason beside it, so nobody wonders where it went.
 */
const ChannelPicker = ({
  channels,
  directChannel,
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
  const directLabel = t('webhook.route.target.direct');
  const directHint = t('webhook.route.form.channel.directHint');

  const query = keyword.trim().toLowerCase();
  const directMatches =
    !!directChannel &&
    (!query ||
      directLabel.toLowerCase().includes(query) ||
      directHint.toLowerCase().includes(query) ||
      (directChannel.title?.toLowerCase().includes(query) ?? false));
  const shownGroups = query
    ? channels.filter((channel) => titleOf(channel.title).toLowerCase().includes(query))
    : channels;
  const totalCount = channels.length + (directChannel ? 1 : 0);
  const shownCount = shownGroups.length + (directMatches ? 1 : 0);
  const allTaken =
    totalCount > 0 &&
    (!directChannel || isDirectChannelTaken(directChannel, taken)) &&
    channels.every((channel) => isChannelFullyTaken(channel, taken));

  const pickGroup = (channel: DeliveryTargetChannel) => {
    onChange({ id: channel.channelId, title: titleOf(channel.title) });
    setOpen(false);
    setKeyword('');
  };

  const pickDirect = () => {
    if (!directChannel) return;
    onChange({
      id: directChannelTargetId(directChannel),
      isDirect: true,
      title: directChannel.title,
    });
    setOpen(false);
    setKeyword('');
  };

  const directRow =
    directChannel &&
    directMatches &&
    (() => {
      const disabled = isDirectChannelTaken(directChannel, taken);
      const targetId = directChannelTargetId(directChannel);
      const selected = !!value?.isDirect || value?.id === targetId;
      return (
        <button
          disabled={disabled}
          key={'direct'}
          title={disabled ? t('webhook.route.form.taken.route') : undefined}
          type={'button'}
          {...stylex.props(styles.item, disabled && styles.itemDisabled)}
          onClick={pickDirect}
        >
          <Icon icon={MessageCircleIcon} size={ICON_SIZE.sm} />
          <Flexbox gap={2} {...stylex.props(styles.itemText)}>
            <Text ellipsis type={disabled ? 'secondary' : undefined}>
              {directLabel}
            </Text>
            <span {...stylex.props(styles.muted)}>
              {disabled ? t('webhook.route.form.taken.route') : directHint}
            </span>
          </Flexbox>
          {selected && <Icon icon={CheckIcon} size={ICON_SIZE.sm} />}
        </button>
      );
    })();

  const groupRow = (channel: DeliveryTargetChannel) => {
    const disabled = isChannelFullyTaken(channel, taken);
    const selected = !value?.isDirect && value?.id === channel.channelId;
    return (
      <button
        disabled={disabled}
        key={channel.channelId}
        title={disabled ? t('webhook.route.form.taken.route') : undefined}
        type={'button'}
        {...stylex.props(styles.item, disabled && styles.itemDisabled)}
        onClick={() => pickGroup(channel)}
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
      {totalCount > SEARCH_THRESHOLD && (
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
        {directRow}
        {shownGroups.map((channel) => groupRow(channel))}
        {loading && (
          <Flexbox horizontal justify={'center'} paddingBlock={8}>
            <Spin size={'small'} />
          </Flexbox>
        )}
        {!loading && !error && totalCount > 0 && shownCount === 0 && (
          <Text style={{ paddingBlock: 12, textAlign: 'center' }} type={'secondary'}>
            {t('webhook.route.form.channel.noMatch')}
          </Text>
        )}
        {/* Every Channel listed is greyed out: say what would make one pickable. */}
        {!query && allTaken && (
          <Text style={{ fontSize: 12, paddingBlock: 8, paddingInline: 8 }} type={'secondary'}>
            {t('webhook.route.form.channel.allTaken')}
          </Text>
        )}
        {!loading && !error && totalCount === 0 && (
          <Text style={{ paddingBlock: 12, paddingInline: 8 }} type={'secondary'}>
            {t('webhook.route.form.channel.none')}
          </Text>
        )}
        {!!error && totalCount === 0 && (
          <Flexbox align={'center'} gap={8} paddingBlock={12}>
            <Text type={'danger'}>{t('webhook.route.form.channel.loadFailed')}</Text>
            <Button onClick={onRetry}>{t('webhook.route.form.channel.retry')}</Button>
          </Flexbox>
        )}
      </Flexbox>
    </Flexbox>
  );

  const triggerLabel = value
    ? value.isDirect
      ? directLabel
      : (value.title ?? t('webhook.route.target.hidden'))
    : t('webhook.route.form.channel.placeholder');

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
        {value && <Icon icon={value.isDirect ? MessageCircleIcon : HashIcon} size={ICON_SIZE.sm} />}
        <Text ellipsis style={{ flex: 1, minWidth: 0 }} type={value ? undefined : 'secondary'}>
          {triggerLabel}
        </Text>
        <Icon icon={ChevronDownIcon} size={ICON_SIZE.sm} />
      </button>
    </Popover>
  );
};

export default ChannelPicker;
