'use client';

import type { SkillSyncChange, SkillSyncRecord } from '@lobechat/electron-client-ipc';
import { Block, Empty, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { ArrowDownIcon, ArrowUpIcon, HistoryIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

const styles = stylex.create({
  row: {
    borderBlockStartColor: cssVar.colorFillSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: { 'default': 1, ':first-child': 0 },
    paddingBlock: 12,
    paddingInline: 16,
  },
});

const ChangeLine = ({
  changes,
  direction,
}: {
  changes: SkillSyncChange[];
  direction: SkillSyncChange['direction'];
}) => {
  const { t } = useTranslation('setting');
  const names = changes.filter((change) => change.direction === direction).map(({ name }) => name);
  if (names.length === 0) return null;

  return (
    <Flexbox horizontal gap={8}>
      <Icon
        icon={direction === 'up' ? ArrowUpIcon : ArrowDownIcon}
        size={ICON_SIZE.sm}
        style={{ flex: 'none', marginBlockStart: 4 }}
      />
      <Text ellipsis={{ rows: 3, tooltip: names.join(', ') }}>
        <Text as={'span'} type={'secondary'}>
          {t(direction === 'up' ? 'skillSync.history.up' : 'skillSync.history.down')}
        </Text>{' '}
        {names.join(', ')}
      </Text>
    </Flexbox>
  );
};

/** What this computer uploaded and downloaded, newest first. */
const SyncHistory = ({ history }: { history: SkillSyncRecord[] }) => {
  const { t } = useTranslation(['setting', 'common']);
  if (history.length === 0)
    return (
      <Empty
        description={t('skillSync.history.empty')}
        icon={HistoryIcon}
        style={{ paddingBlock: 48 }}
      />
    );

  const timeOf = (at: number) => {
    const time = dayjs(at);
    const day = time.isSame(dayjs(), 'day')
      ? t('common:time.today')
      : time.format(
          t(
            time.isSame(dayjs(), 'year')
              ? 'common:time.formatThisYear'
              : 'common:time.formatOtherYear',
          ),
        );
    return `${day} ${time.format('HH:mm')}`;
  };

  return (
    <Block variant={'outlined'}>
      {history.map(({ at, changes, trigger }) => (
        <Flexbox horizontal gap={16} key={at} {...stylex.props(styles.row)}>
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <ChangeLine changes={changes} direction={'up'} />
            <ChangeLine changes={changes} direction={'down'} />
          </Flexbox>
          <Flexbox horizontal align={'center'} flex={'none'} gap={8} height={22}>
            {trigger === 'auto' && <Tag size={'small'}>{t('skillSync.history.auto')}</Tag>}
            <Text fontSize={12} type={'secondary'}>
              {timeOf(at)}
            </Text>
          </Flexbox>
        </Flexbox>
      ))}
    </Block>
  );
};

SyncHistory.displayName = 'SkillSyncHistory';

export default SyncHistory;
