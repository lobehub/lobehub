'use client';

import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import SkeletonBar from '@/components/Skeleton/Bar';
import { densityTokens } from '@/styles/density.stylex';

import { formatPercent, usageLevel, type UsageThresholds } from './DeviceHealth/format';
import { usageTextColor } from './DeviceHealth/shared';
import { UsageBar } from './DeviceHealth/UsageMeter';
import { overviewRowMarker } from './markers.stylex';

const CARD_PADDING = densityTokens['--lobe-density-card-padding'];
const SECTION_GAP = densityTokens['--lobe-density-section-gap'];

export const detailStyles = stylex.create({
  card: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  cardBody: {
    padding: CARD_PADDING,
  },
  cardHeader: {
    paddingBlock: '10px',
    paddingInline: CARD_PADDING,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  code: {
    overflow: 'hidden',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '13px',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Two info cards side by side, stacking once the column gets narrow. The
  // `min(100%, …)` floor lets a lone column shrink below it on a phone instead
  // of overflowing the padded settings container.
  infoGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
    gap: SECTION_GAP,
  },
  // Rows follow the card header contiguously (`UnattendedAccess` included), so
  // "after another row" is "after a marked sibling".
  row: {
    minHeight: '48px',
    paddingBlock: '10px',
    paddingInline: CARD_PADDING,
    borderBlockStartWidth: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', overviewRowMarker)]: '1px',
    },
    borderBlockStartStyle: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', overviewRowMarker)]: 'solid',
    },
    borderBlockStartColor: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', overviewRowMarker)]: cssVar.colorBorderSecondary,
    },
  },
  statGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
    gap: SECTION_GAP,
  },
  statusPill: {
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '10px',
    borderRadius: '999px',
    fontSize: '13px',
    fontWeight: 500,
  },
});

interface DetailCardProps {
  children: ReactNode;
  extra?: ReactNode;
  icon: LucideIcon;
  /** Rows draw their own padding; free-form content gets the card's. */
  padded?: boolean;
  title: string;
}

export const DetailCard = ({ children, extra, icon, padded = true, title }: DetailCardProps) => (
  <section {...stylex.props(detailStyles.card)}>
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(detailStyles.cardHeader).className}
      distribution={'space-between'}
      gap={8}
    >
      <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 13 }}>
        <Icon icon={icon} style={{ color: cssVar.colorTextTertiary }} />
        <Text fontSize={13} weight={500}>
          {title}
        </Text>
      </Flexbox>
      {extra}
    </Flexbox>
    {padded ? <div {...stylex.props(detailStyles.cardBody)}>{children}</div> : children}
  </section>
);

export const InfoRow = ({
  children,
  icon,
  label,
}: {
  children: ReactNode;
  icon: LucideIcon;
  label: string;
}) => (
  <Flexbox
    horizontal
    align={'center'}
    className={stylex.props(overviewRowMarker, detailStyles.row).className}
    distribution={'space-between'}
    gap={16}
  >
    <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none', fontSize: 13 }}>
      <Icon icon={icon} style={{ color: cssVar.colorTextTertiary }} />
      <Text fontSize={13} type={'secondary'}>
        {label}
      </Text>
    </Flexbox>
    <Flexbox
      horizontal
      align={'center'}
      gap={8}
      justify={'flex-end'}
      style={{ minWidth: 0, textAlign: 'end' }}
    >
      {children}
    </Flexbox>
  </Flexbox>
);

export const EmptyValue = () => <Text type={'secondary'}>—</Text>;

interface StatCardProps {
  detail?: string;
  icon: LucideIcon;
  /** First read still in flight: placeholders in the reading's own line boxes. */
  loading?: boolean;
  thresholds?: UsageThresholds;
  title: string;
  value: number | null | undefined;
}

/** One reading at a glance: the big share, its absolute size, and the segmented bar. */
export const StatCard = ({ detail, icon, loading, thresholds, title, value }: StatCardProps) => (
  <DetailCard icon={icon} title={title}>
    {loading ? (
      <Flexbox aria-busy gap={14}>
        <Flexbox justify={'center'} style={{ height: 34 }}>
          <SkeletonBar height={24} width={72} />
        </Flexbox>
        <SkeletonBar height={8} />
      </Flexbox>
    ) : (
      <Flexbox gap={14}>
        <Flexbox horizontal align={'baseline'} distribution={'space-between'} gap={8}>
          <Text
            fontSize={28}
            style={{ color: usageTextColor(usageLevel(value, thresholds)), lineHeight: 1.2 }}
            weight={600}
          >
            {formatPercent(value)}
          </Text>
          {detail && (
            <Text ellipsis fontSize={13} type={'secondary'}>
              {detail}
            </Text>
          )}
        </Flexbox>
        <UsageBar height={8} thresholds={thresholds} value={value} />
      </Flexbox>
    )}
  </DetailCard>
);
