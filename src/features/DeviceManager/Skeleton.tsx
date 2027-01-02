'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { densityTokens } from '@/styles/density.stylex';

import DeviceGrid from './DeviceGrid';
import DeviceList from './DeviceList';
import { deviceListRowMarker, skeletonDetailRowMarker } from './markers.stylex';

const CARD_PADDING = densityTokens['--lobe-density-card-padding'];

const styles = stylex.create({
  // Same frame and sections as `DeviceCard`.
  body: { paddingBlock: '16px', paddingInline: '20px' },
  // Same frame as `DetailCard` in `DeviceOverview`.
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
  detailGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
    gap: densityTokens['--lobe-density-section-gap'],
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
  tabs: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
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
  footer: {
    minHeight: '40px',
    marginBlockStart: 'auto',
    paddingBlock: '10px',
    paddingInline: '20px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  // Always two rows of cards: 2 cards in the single-column narrow layout, 4 in
  // the two-column desktop grid.
  cardInTwoRows: {
    display: {
      'default': 'flex',
      ':nth-child(n + 3)': 'none',
      '@container device-grid (min-width: 600px)': 'flex',
    },
  },
  listRow: {
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) auto',
      '@container device-list (min-width: 720px)': 'minmax(0, 1fr) 168px 140px 32px',
    },
    columnGap: '16px',
    alignItems: 'center',
    minHeight: '60px',
    paddingBlock: '12px',
    paddingInline: '16px',
    borderBlockStartWidth: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', deviceListRowMarker)]: '1px',
    },
    borderBlockStartStyle: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', deviceListRowMarker)]: 'solid',
    },
    borderBlockStartColor: {
      default: null,
      [stylex.when.siblingBefore(':is(*)', deviceListRowMarker)]: cssVar.colorBorderSecondary,
    },
  },
  listRowWithEnroller: {
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) auto',
      '@container device-list (min-width: 720px)': 'minmax(0, 1fr) 168px 140px 64px',
    },
  },
  listRowDesktopCol: {
    display: {
      'default': 'none',
      '@container device-list (min-width: 720px)': 'flex',
    },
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

const CardSkeleton = () => (
  <div {...stylex.props(styles.card, styles.cardInTwoRows)}>
    <Flexbox className={stylex.props(styles.body).className}>
      <Flexbox horizontal align={'center'} gap={16}>
        <SkeletonBar height={48} radius={12} width={48} />
        <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
          <Line barHeight={16} height={24} width={'60%'} />
          <Line barHeight={12} height={20} width={'36%'} />
        </Flexbox>
      </Flexbox>
    </Flexbox>
    <Flexbox horizontal align={'center'} className={stylex.props(styles.footer).className} gap={8}>
      <SkeletonBar height={8} radius={'50%'} width={8} />
      <Line barHeight={12} height={20} width={'48%'} />
    </Flexbox>
  </div>
);

/**
 * Loading placeholder in the card grid's shape — two rows of `DeviceCard`
 * outlines — so loading → loaded is a content swap, not a relayout (ux §4.1).
 */
export const DeviceGridSkeleton = memo(() => (
  <DeviceGrid>
    {Array.from({ length: 4 }, (_, index) => (
      <CardSkeleton key={index} />
    ))}
  </DeviceGrid>
));

DeviceGridSkeleton.displayName = 'DeviceGridSkeleton';

export const DeviceListSkeleton = memo<{ showEnroller?: boolean }>(({ showEnroller = false }) => (
  <DeviceList showEnroller={showEnroller}>
    {Array.from({ length: 4 }, (_, index) => (
      <div
        {...stylex.props(
          deviceListRowMarker,
          styles.listRow,
          showEnroller && styles.listRowWithEnroller,
        )}
        key={index}
      >
        <Flexbox horizontal align={'center'} gap={12} style={{ minWidth: 0 }}>
          <SkeletonBar height={36} radius={10} width={36} />
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Line barHeight={14} height={20} width={'48%'} />
            <Line barHeight={11} height={16} width={'32%'} />
          </Flexbox>
        </Flexbox>
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.listRowDesktopCol).className}
          gap={8}
        >
          <SkeletonBar height={8} radius={'50%'} width={8} />
          <Line barHeight={12} height={18} width={72} />
        </Flexbox>
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.listRowDesktopCol).className}
        >
          <Line barHeight={12} height={18} width={84} />
        </Flexbox>
        <Flexbox horizontal justify={'flex-end'}>
          <SkeletonBar height={20} radius={6} width={20} />
        </Flexbox>
      </div>
    ))}
  </DeviceList>
));

DeviceListSkeleton.displayName = 'DeviceListSkeleton';

/**
 * The devices list as `DeviceManager` lays it out: the toolbar (leading slot —
 * the workspace visibility tabs — then refresh + primary connect button) above
 * the same card grid the list shows while it loads, so the chunk wait hands
 * over to the data wait without a second skeleton. The personal page has no
 * visibility tabs, so it passes `leading={false}`.
 */
export const DevicesListSkeleton = ({ leading = true }: { leading?: boolean }) => (
  <Flexbox aria-busy data-testid={'devices-list-skeleton'} gap={16}>
    <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
      <div>{leading && <SkeletonBar height={36} width={200} />}</div>
      <Flexbox horizontal align={'center'} gap={8}>
        <SkeletonBar height={36} width={36} />
        <SkeletonBar height={36} width={140} />
      </Flexbox>
    </Flexbox>
    <DeviceGridSkeleton />
  </Flexbox>
);

interface DetailCardShape {
  /** `InfoRow` labels; activity cards list topics / agents instead. */
  labels?: readonly string[];
  rows: number;
  titleKey: string;
}

const DETAIL_CARDS: DetailCardShape[] = [
  {
    labels: [
      'devices.detail.status',
      'devices.detail.os',
      'devices.detail.connections',
      'devices.detail.lastConnected',
    ],
    rows: 4,
    titleKey: 'devices.detail.runtime',
  },
  {
    labels: [
      'devices.card.hostname',
      'devices.detail.architecture',
      'devices.detail.cpu',
      'devices.detail.memory',
      'devices.card.workingDir',
    ],
    rows: 5,
    titleKey: 'devices.detail.specs',
  },
  { rows: 2, titleKey: 'devices.activity.runningTopics.title' },
  { rows: 2, titleKey: 'devices.activity.boundAgents.title' },
];

/**
 * `DeviceDetail` while the device list resolves: the back button, the 56px icon
 * tile + name + id header, the tab strip and the overview's two rows of info
 * cards. Static copy (back, tab and card labels) renders as text.
 */
export const DeviceDetailSkeleton = memo(() => {
  const { t } = useTranslation('setting');

  return (
    <Flexbox aria-busy data-testid={'device-detail-skeleton'} gap={24}>
      <Flexbox horizontal>
        <Flexbox horizontal align={'center'} gap={6} height={24} paddingInline={7}>
          <SkeletonBar height={14} width={14} />
          <Text type={'secondary'}>{t('devices.detail.back')}</Text>
        </Flexbox>
      </Flexbox>
      <Flexbox horizontal align={'center'} gap={16}>
        <SkeletonBar height={56} radius={14} width={56} />
        <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
          <Line barHeight={22} height={33} width={220} />
          <Line barHeight={13} height={24} width={280} />
        </Flexbox>
      </Flexbox>
      <Flexbox horizontal className={stylex.props(styles.tabs).className} gap={24} height={46}>
        {(['overview', 'files', 'agents'] as const).map((key) => (
          <Flexbox horizontal align={'center'} gap={6} key={key}>
            <SkeletonBar height={14} width={14} />
            <Text type={key === 'overview' ? undefined : 'secondary'}>
              {t(`devices.detail.tabs.${key}`)}
            </Text>
          </Flexbox>
        ))}
      </Flexbox>
      <div {...stylex.props(styles.detailGrid)}>
        {DETAIL_CARDS.map((card, index) => (
          <section key={index} {...stylex.props(styles.detailCard)}>
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.detailCardHeader).className}
              gap={8}
            >
              <SkeletonBar height={14} width={14} />
              <Text fontSize={13} weight={500}>
                {t(card.titleKey as any)}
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
                {card.labels ? (
                  <Flexbox horizontal align={'center'} gap={8}>
                    <SkeletonBar height={14} width={14} />
                    <Text fontSize={13} type={'secondary'}>
                      {t(card.labels[row] as any)}
                    </Text>
                  </Flexbox>
                ) : (
                  <Line barHeight={13} height={28} width={160 + (row % 2) * 48} />
                )}
                <Line barHeight={13} height={28} width={card.labels ? 120 + (row % 3) * 32 : 48} />
              </Flexbox>
            ))}
          </section>
        ))}
      </div>
    </Flexbox>
  );
});

DeviceDetailSkeleton.displayName = 'DeviceDetailSkeleton';

/** Route fallback for the workspace devices page (visibility tabs + toolbar + grid). */
const DevicesPageSkeleton = () => <DevicesListSkeleton />;

export default DevicesPageSkeleton;
