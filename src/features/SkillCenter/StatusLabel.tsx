'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import PublishedTime from '@/components/PublishedTime';

import SkillAuthor from './SkillAuthor';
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

/** How this computer and the cloud compare, or whose skill it is and when it changed where that is unknown. */
const StatusLabel = ({ card }: { card: SkillCardData }) => {
  const { t } = useTranslation('setting');
  const { entry, item, status } = card;

  if (!status)
    return (
      item && (
        <Flexbox horizontal align={'center'} gap={10} style={{ minWidth: 0, overflow: 'hidden' }}>
          <SkillAuthor skill={item} />
          {/* On a narrow card a long name is cut, not the date. */}
          <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
            {t('agentSkillDetail.updatedAt')}{' '}
            <PublishedTime
              date={new Date(item.updatedAt).toISOString()}
              style={{ color: 'inherit' }}
            />
          </Text>
        </Flexbox>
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
