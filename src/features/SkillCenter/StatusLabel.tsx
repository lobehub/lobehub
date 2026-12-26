'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import PublishedTime from '@/components/PublishedTime';

import type { SkillCardData } from './skillCards';

const styles = stylex.create({
  change: { backgroundColor: cssVar.colorInfo },
  dot: {
    borderRadius: '50%',
    flex: 'none',
    height: 7,
    width: 7,
  },
  hollow: {
    borderColor: cssVar.colorTextQuaternary,
    borderStyle: 'solid',
    borderWidth: 1.5,
    boxSizing: 'border-box',
  },
  synced: { backgroundColor: cssVar.colorSuccess },
  warning: { backgroundColor: cssVar.colorWarning },
});

export const WarningDot = () => <span {...stylex.props(styles.dot, styles.warning)} />;

const toneOf = ({ status, view }: SkillCardData) => {
  if (view.warning) return styles.warning;
  if (status === 'synced') return styles.synced;
  if (status === 'cloudChanges' || status === 'localChanges') return styles.change;
  return styles.hollow;
};

/** How this computer and the cloud compare, or when the skill changed where that is unknown. */
const StatusLabel = ({ card }: { card: SkillCardData }) => {
  const { t } = useTranslation('setting');
  const { entry, item, status } = card;

  if (!status)
    return (
      item && (
        <Text ellipsis fontSize={12} style={{ minWidth: 0 }} type={'secondary'}>
          {t('agentSkillDetail.updatedAt')}{' '}
          <PublishedTime
            date={new Date(item.updatedAt).toISOString()}
            style={{ color: 'inherit' }}
          />
        </Text>
      )
    );
  return (
    <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
      <span {...stylex.props(styles.dot, toneOf(card))} />
      <Text ellipsis fontSize={12} type={'secondary'}>
        {t(`skillCenter.status.${status}`, { count: entry?.duplicates?.length ?? 2 })}
      </Text>
    </Flexbox>
  );
};

StatusLabel.displayName = 'SkillStatusLabel';

export default StatusLabel;
