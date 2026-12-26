'use client';

import type { SkillSyncRecord } from '@lobechat/electron-client-ipc';
import { Empty, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CloudIcon,
  HistoryIcon,
  LaptopIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@/const/iconSize';
import SkillIcon from '@/features/Marketplace/Skills/SkillIcon';

import { historyByDay, type SyncedSkill } from './historyByDay';
import { useSkillCenter } from './useSkillCenter';

const NARROW = '@container (max-width: 560px)';

const styles = stylex.create({
  cell: {
    alignItems: 'center',
    color: cssVar.colorTextSecondary,
    display: 'flex',
    fontSize: 13,
    gap: 6,
    whiteSpace: 'nowrap',
  },
  end: { justifyContent: 'flex-end' },
  extra: { display: { default: 'flex', [NARROW]: 'none' } },
  head: { color: cssVar.colorTextDescription, fontSize: 12, minHeight: 32 },
  name: { gap: 12, minWidth: 0 },
  root: { containerType: 'inline-size' },
  row: {
    alignItems: 'center',
    display: 'grid',
    gap: 16,
    gridTemplateColumns: {
      default: 'minmax(0, 1fr) 72px 148px 48px 48px',
      [NARROW]: 'minmax(0, 1fr) 72px 48px',
    },
    minHeight: 44,
  },
});

const Row = ({ item, title }: { item: SyncedSkill; title: string }) => {
  const { t } = useTranslation('setting');
  const up = item.direction === 'up';
  const [from, to] = up ? [LaptopIcon, CloudIcon] : [CloudIcon, LaptopIcon];

  return (
    <div role={'row'} {...stylex.props(styles.row)}>
      <div role={'cell'} {...stylex.props(styles.cell, styles.name)}>
        <SkillIcon size={ICON_DISPLAY_SIZE.xs} />
        <Text ellipsis title={item.name}>
          {title}
        </Text>
      </div>
      <div role={'cell'} {...stylex.props(styles.cell)}>
        <Icon icon={up ? ArrowUpIcon : ArrowDownIcon} size={ICON_SIZE.sm} />
        {t(up ? 'skillSync.history.up' : 'skillSync.history.down')}
      </div>
      <div role={'cell'} {...stylex.props(styles.cell, styles.extra)}>
        <Icon icon={from} size={ICON_SIZE.sm} />
        <Icon icon={ArrowRightIcon} size={ICON_SIZE.xs} />
        <Icon icon={to} size={ICON_SIZE.sm} />
        {t(up ? 'skillCenter.history.cloud' : 'skillCenter.history.computer')}
      </div>
      <div role={'cell'} {...stylex.props(styles.cell, styles.extra)}>
        {t(item.trigger === 'auto' ? 'skillSync.history.auto' : 'skillCenter.history.manual')}
      </div>
      <div role={'cell'} {...stylex.props(styles.cell, styles.end)}>
        {dayjs(item.at).format('HH:mm')}
      </div>
    </div>
  );
};

/** What this computer uploaded and downloaded, newest first. */
const SyncHistory = ({ history }: { history: SkillSyncRecord[] }) => {
  const { t } = useTranslation(['setting', 'common']);
  const { cards } = useSkillCenter();
  if (history.length === 0)
    return (
      <Empty
        description={t('skillSync.history.empty')}
        icon={HistoryIcon}
        style={{ paddingBlock: 48 }}
      />
    );

  const titles = new Map(cards.map(({ name, title }) => [name, title]));
  const dayLabel = (day: string) => {
    const date = dayjs(day);
    const today = dayjs();
    if (date.isSame(today, 'day')) return t('common:time.today');
    if (date.isSame(today.subtract(1, 'day'), 'day')) return t('common:time.yesterday');
    return date.format(
      t(date.isSame(today, 'year') ? 'common:time.formatThisYear' : 'common:time.formatOtherYear'),
    );
  };

  return (
    <div role={'table'} {...stylex.props(styles.root)}>
      <div role={'row'} {...stylex.props(styles.row, styles.head)}>
        <Text fontSize={12} role={'columnheader'} type={'secondary'}>
          {t('skillCenter.history.skill')}
        </Text>
        <Text fontSize={12} role={'columnheader'} type={'secondary'}>
          {t('skillCenter.history.direction')}
        </Text>
        <div role={'columnheader'} {...stylex.props(styles.cell, styles.head, styles.extra)}>
          {t('skillCenter.history.to')}
        </div>
        <div role={'columnheader'} {...stylex.props(styles.cell, styles.head, styles.extra)}>
          {t('skillCenter.history.how')}
        </div>
        <Text fontSize={12} role={'columnheader'} style={{ textAlign: 'end' }} type={'secondary'}>
          {t('skillCenter.history.time')}
        </Text>
      </div>
      {historyByDay(history).map(({ day, items }) => (
        <Flexbox key={day} paddingBlock={8} role={'rowgroup'}>
          <Text fontSize={12} type={'secondary'}>
            {dayLabel(day)}
          </Text>
          {items.map((item) => (
            <Row item={item} key={item.key} title={titles.get(item.name) ?? item.name} />
          ))}
        </Flexbox>
      ))}
    </div>
  );
};

SyncHistory.displayName = 'SkillSyncHistory';

export default SyncHistory;
