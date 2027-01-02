'use client';

import type { WidgetLevelFilter } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import type { DashboardListItem } from '@/services/dashboard';
import { densityTokens } from '@/styles/density.stylex';

import DashboardActionsMenu from '../DashboardActionsMenu';
import DashboardAvatar from '../DashboardAvatar';
import { dashboardListCardMarker } from './markers.stylex';

export const dashboardListStyles = stylex.create({
  card: {
    position: 'relative',
    display: 'block',
    height: '100%',
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    color: 'inherit',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: { 'default': null, ':hover': cssVar.boxShadowTertiary },
    transition: `border-color ${cssVar.motionDurationMid}, box-shadow ${cssVar.motionDurationMid}`,
  },
  description: {
    /* Two lines reserved, so cards with and without a description line up. */
    minHeight: 'calc(2 * 1.6em)',
    fontSize: '13px',
    lineHeight: 1.6,
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
    gap: densityTokens['--lobe-density-section-gap'],
  },
  menu: {
    position: 'absolute',
    insetBlockStart: '12px',
    insetInlineEnd: '12px',
    opacity: {
      'default': 0,
      ':focus-within': 1,
      ':has([aria-expanded="true"])': 1,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', dashboardListCardMarker)]: 1,
    },
    transition: `opacity ${cssVar.motionDurationMid}`,
  },
  meta: {
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
});

interface DashboardListCardProps {
  dashboard: DashboardListItem;
  /** Where the card opens the board, e.g. `/dashboard/<id>` or a project's board page. */
  href: string;
  /** The list the card sits in, refreshed after a rename or trash. */
  level?: WidgetLevelFilter;
}

/** One board in a board list: name, description, freshness and the board menu. */
const DashboardListCard = memo<DashboardListCardProps>(({ dashboard, href, level }) => {
  const { t } = useTranslation('dashboard');

  return (
    <div
      {...stylex.props(dashboardListStyles.card, dashboardListCardMarker)}
      data-dashboard-id={dashboard.id}
    >
      <WorkspaceLink style={{ color: 'inherit', display: 'block' }} to={href}>
        <Flexbox gap={12}>
          <Flexbox horizontal align={'center'} gap={12} style={{ paddingInlineEnd: 24 }}>
            <DashboardAvatar icon={dashboard.icon} size={36} title={dashboard.title} />
            <Text ellipsis fontSize={15} weight={600}>
              {dashboard.title}
            </Text>
          </Flexbox>
          <Text
            className={stylex.props(dashboardListStyles.description).className}
            ellipsis={{ rows: 2 }}
            style={{
              color: dashboard.description ? cssVar.colorTextSecondary : cssVar.colorTextQuaternary,
            }}
          >
            {dashboard.description || t('list.noDescription')}
          </Text>
          <span {...stylex.props(dashboardListStyles.meta)}>
            {t('list.updatedAt', { time: dayjs(dashboard.updatedAt).fromNow() })}
          </span>
        </Flexbox>
      </WorkspaceLink>
      <span data-dashboard-menu {...stylex.props(dashboardListStyles.menu)}>
        <DashboardActionsMenu dashboard={dashboard} level={level} />
      </span>
    </div>
  );
});

DashboardListCard.displayName = 'DashboardListCard';

export default DashboardListCard;
