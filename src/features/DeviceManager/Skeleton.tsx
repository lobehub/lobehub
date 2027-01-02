'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { densityTokens } from '@/styles/density.stylex';

import { skeletonDetailRowMarker } from './markers.stylex';

const CARD_PADDING = densityTokens['--lobe-density-card-padding'];

const styles = stylex.create({
  // Same frame as `DetailCard`.
  detailCard: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
  },
  detailCardHeader: {
    paddingBlock: '10px',
    paddingInline: CARD_PADDING,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  // Rows follow the card header contiguously, so "after another row" is "after
  // a marked sibling".
  detailRow: {
    minHeight: '48px',
    paddingBlock: '10px',
    paddingInline: CARD_PADDING,
    borderBlockStartWidth: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', skeletonDetailRowMarker)]: '1px',
    },
    borderBlockStartStyle: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', skeletonDetailRowMarker)]: 'solid',
    },
    borderBlockStartColor: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', skeletonDetailRowMarker)]: cssVar.colorBorderSecondary,
    },
  },
  divider: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  // Same frame as `DeviceList` and `DeviceRow`.
  list: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
  },
  row: { minHeight: '64px', paddingBlock: '12px', paddingInline: '16px' },
  tabs: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});

/** A text placeholder centered in the line box of the text it stands in for. */
const Line = ({
  barHeight,
  height,
  width,
}: {
  barHeight: number;
  height: number;
  width: number | string;
}) => (
  <Flexbox justify={'center'} style={{ height, minWidth: 0 }}>
    <SkeletonBar height={barHeight} width={width} />
  </Flexbox>
);

/**
 * Loading placeholder in the list's shape — rows of `DeviceRow` outlines — so
 * loading → loaded is a content swap, not a relayout (ux §4.1).
 */
export const DeviceListSkeleton = memo(() => (
  <div {...stylex.props(styles.list)}>
    {Array.from({ length: 4 }, (_, index) => (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.row, index > 0 && styles.divider).className}
        gap={12}
        key={index}
      >
        <SkeletonBar height={20} width={20} />
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Line barHeight={14} height={22} width={160 + (index % 2) * 60} />
          <Line barHeight={12} height={20} width={72} />
        </Flexbox>
        <Flexbox gap={2} style={{ width: 200 }}>
          <Line barHeight={12} height={20} width={64} />
          <Line barHeight={12} height={20} width={120} />
        </Flexbox>
        <SkeletonBar height={24} width={24} />
      </Flexbox>
    ))}
  </div>
));

DeviceListSkeleton.displayName = 'DeviceListSkeleton';

/**
 * The devices list as `DeviceManager` lays it out: the toolbar (leading slot —
 * the workspace visibility tabs — then the add menu and refresh) above the same
 * rows the list shows while it loads, so the chunk wait hands over to the data
 * wait without a second skeleton. The personal page has no visibility tabs, so
 * it passes `leading={false}`.
 */
export const DevicesListSkeleton = ({ leading = true }: { leading?: boolean }) => (
  <Flexbox aria-busy data-testid={'devices-list-skeleton'} gap={16}>
    <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
      <div>{leading && <SkeletonBar height={36} width={200} />}</div>
      <Flexbox horizontal align={'center'} gap={8}>
        <SkeletonBar height={36} width={132} />
        <SkeletonBar height={36} width={36} />
      </Flexbox>
    </Flexbox>
    <DeviceListSkeleton />
  </Flexbox>
);

const DETAIL_CARDS = [
  { rows: 2, titleKey: 'devices.detail.agentsCard' },
  { rows: 3, titleKey: 'devices.detail.tabs.agents' },
] as const;

/**
 * `DeviceDetail` while the device list resolves: the back button, the icon
 * tile + name + status header, the tab strip and the overview's first cards.
 * Static copy (back, tab and card labels) renders as text.
 */
export const DeviceDetailSkeleton = memo(() => {
  const { t } = useTranslation('setting');

  return (
    <Flexbox aria-busy data-testid={'device-detail-skeleton'} gap={24}>
      <Flexbox gap={16}>
        <Flexbox horizontal>
          <Flexbox horizontal align={'center'} gap={6} height={24} paddingInline={7}>
            <SkeletonBar height={14} width={14} />
            <Text type={'secondary'}>{t('devices.detail.back')}</Text>
          </Flexbox>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={16}>
          <SkeletonBar height={48} radius={12} width={48} />
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Line barHeight={22} height={33} width={220} />
            <Line barHeight={13} height={20} width={280} />
          </Flexbox>
        </Flexbox>
      </Flexbox>
      <Flexbox horizontal className={stylex.props(styles.tabs).className} gap={24} height={46}>
        {(['overview', 'files', 'monitoring'] as const).map((key) => (
          <Flexbox horizontal align={'center'} gap={6} key={key}>
            <SkeletonBar height={14} width={14} />
            <Text type={key === 'overview' ? undefined : 'secondary'}>
              {t(`devices.detail.tabs.${key}`)}
            </Text>
          </Flexbox>
        ))}
      </Flexbox>
      <Flexbox gap={16}>
        {DETAIL_CARDS.map((card) => (
          <section key={card.titleKey} {...stylex.props(styles.detailCard)}>
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.detailCardHeader).className}
              gap={8}
            >
              <SkeletonBar height={14} width={14} />
              <Text fontSize={13} weight={500}>
                {t(card.titleKey)}
              </Text>
            </Flexbox>
            {Array.from({ length: card.rows }, (_, row) => (
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(skeletonDetailRowMarker, styles.detailRow).className}
                justify={'space-between'}
                key={row}
              >
                <Line barHeight={13} height={28} width={160 + (row % 2) * 48} />
                <Line barHeight={13} height={28} width={48} />
              </Flexbox>
            ))}
          </section>
        ))}
      </Flexbox>
    </Flexbox>
  );
});

DeviceDetailSkeleton.displayName = 'DeviceDetailSkeleton';

/** Route fallback for the workspace devices page (visibility tabs + toolbar + list). */
const DevicesPageSkeleton = () => <DevicesListSkeleton />;

export default DevicesPageSkeleton;
