'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isCodingPlanDevice } from '@lobechat/types';
import { ActionIcon, DropdownMenu, Flexbox, Icon, Tag, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CloudIcon, LockIcon, MoreVerticalIcon, TriangleAlertIcon } from 'lucide-react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { WorkspaceAdminCloudDeviceGovernance } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
import PrivateLockIcon from '@/components/PrivateLockIcon';
import UserAvatar from '@/components/UserAvatar';
import { ICON_SIZE } from '@/const/iconSize';

import { SingleLoadBar } from './DeviceLoadBar';
import { buildDeviceListMetaParts } from './deviceViewMode';
import { getDeviceIcon } from './getDeviceIcon';
import { CodingPlanDeviceBadge } from './ManagedDeviceBadge';
import { deviceListRowMarker } from './markers.stylex';
import { useDeviceItemModel } from './useDeviceItemModel';

const styles = stylex.create({
  actionsCell: {
    gridColumn: {
      'default': '2',
      '@container device-list (min-width: 720px)': '4',
    },
    gridRow: '1',
    justifySelf: 'end',
  },
  cycleUsage: {
    flex: 'none',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  emptyLoadDash: {
    display: {
      'default': 'none',
      '@container device-list (min-width: 720px)': 'inline',
    },
    fontSize: '13px',
    color: cssVar.colorTextQuaternary,
  },
  iconTile: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '36px',
    height: '36px',
    borderRadius: '10px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  identityCell: {
    gridColumn: '1',
    gridRow: '1',
    minWidth: '0',
  },
  loadCell: {
    gridColumn: {
      'default': '2',
      '@container device-list (min-width: 720px)': '3',
    },
    gridRow: {
      'default': '2',
      '@container device-list (min-width: 720px)': '1',
    },
    justifySelf: {
      'default': 'end',
      '@container device-list (min-width: 720px)': 'start',
    },
    minWidth: '0',
  },
  metaLine: {
    overflow: 'hidden',
    minWidth: '0',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '18px',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  presence: {
    flex: 'none',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
  },
  // Same column tracks as `DeviceList` header on desktop; stacks status + load
  // onto a second indented row on narrow viewports.
  row: {
    cursor: 'pointer',
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) auto',
      '@container device-list (min-width: 720px)': 'minmax(0, 1fr) 168px 140px 32px',
    },
    rowGap: {
      'default': '6px',
      '@container device-list (min-width: 720px)': '0',
    },
    columnGap: {
      'default': '12px',
      '@container device-list (min-width: 720px)': '16px',
    },
    alignItems: 'center',
    minWidth: '0',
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
    backgroundColor: {
      'default': cssVar.colorBgContainer,
      ':hover': cssVar.colorFillQuaternary,
    },
    backgroundImage: 'none',
    transition: {
      'default': 'background-color 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  rowReadOnly: {
    cursor: 'default',
    backgroundColor: cssVar.colorBgContainer,
  },
  rowWithEnroller: {
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) auto',
      '@container device-list (min-width: 720px)': 'minmax(0, 1fr) 168px 140px 64px',
    },
  },
  statusCell: {
    gridColumn: {
      'default': '1',
      '@container device-list (min-width: 720px)': '2',
    },
    gridRow: {
      'default': '2',
      '@container device-list (min-width: 720px)': '1',
    },
    minWidth: '0',
    paddingInlineStart: {
      'default': '48px',
      '@container device-list (min-width: 720px)': '0',
    },
  },
});

interface DeviceListRowProps {
  /** Workspace admin governance metadata & limited actions for managed cloud devices. */
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  device: DeviceListItem;
  /** Id fragment shown beside the metadata when another device shares the name. */
  idFragment?: string;
  isCurrent?: boolean;
  /** Open this device's detail page (omitted for admin governance-only private devices). */
  onOpen?: () => void;
  /** Reserve trailing space for workspace enroller avatars to match `DeviceList`. */
  showEnroller?: boolean;
}

const DeviceListRow = memo<DeviceListRowProps>(
  ({ adminGovernance, device, idFragment, isCurrent, onOpen, showEnroller = false }) => {
    const rowRef = useRef<HTMLDivElement>(null);
    const { t } = useTranslation('setting');
    const { t: tCommon } = useTranslation('common');
    const {
      displayName,
      enrollerName,
      hasDistinctHostname,
      isFallback,
      isGovernanceOnly,
      isManaged,
      loadTooltip,
      managedSpecLabel,
      menuItems,
      overallLoad,
      platformLabel,
      statusDanger,
      statusDotColor,
      statusText,
      statusTooltip,
    } = useDeviceItemModel({
      adminGovernance,
      containerRef: rowRef,
      device,
      isCurrent,
    });

    const metaParts = buildDeviceListMetaParts({
      device,
      hasDistinctHostname,
      idFragment,
      isGovernanceOnly,
      managedSpecLabel,
      platformLabel,
      sharedByLabel: t('devices.share.sharedByTag', { name: enrollerName }),
      sharedWorkspacesLabel: device.sharedWorkspaces?.length
        ? t('devices.share.badge', { count: device.sharedWorkspaces.length })
        : undefined,
    });
    const metaText = metaParts.join(' · ');

    const statusLabel = (
      <Text
        ellipsis
        fontSize={13}
        style={{ minWidth: 0 }}
        type={statusDanger ? 'danger' : 'secondary'}
      >
        {statusText}
      </Text>
    );

    const hasLoadOrUsage = Boolean(
      (overallLoad && loadTooltip) || adminGovernance?.cycleUsageLabel,
    );

    return (
      <div
        {...stylex.props(
          deviceListRowMarker,
          styles.row,
          showEnroller && styles.rowWithEnroller,
          isGovernanceOnly && styles.rowReadOnly,
        )}
        data-governance-only={isGovernanceOnly ? 'true' : undefined}
        data-testid={'device-list-row'}
        ref={rowRef}
        role={onOpen ? 'link' : undefined}
        tabIndex={onOpen ? 0 : undefined}
        onClick={onOpen}
        onKeyDown={
          onOpen
            ? (e) => {
                if (e.key === 'Enter' && e.target === e.currentTarget) {
                  e.preventDefault();
                  onOpen();
                }
              }
            : undefined
        }
      >
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.identityCell).className}
          gap={12}
        >
          <div {...stylex.props(styles.iconTile)}>
            {isManaged ? (
              <Icon icon={CloudIcon} size={ICON_SIZE.lg} />
            ) : (
              getDeviceIcon(device.platform, ICON_SIZE.lg)
            )}
          </div>
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
              <Text ellipsis fontSize={14} weight={600}>
                {displayName}
              </Text>
              {isCodingPlanDevice(device) && <CodingPlanDeviceBadge />}
              {adminGovernance?.memberPrivateBadge ? (
                <Tooltip title={adminGovernance.privateLockTooltip}>
                  <Tag
                    color={'warning'}
                    icon={<Icon icon={LockIcon} />}
                    size={'small'}
                    style={{ flex: 'none' }}
                  >
                    {adminGovernance.memberPrivateBadge}
                  </Tag>
                </Tooltip>
              ) : (
                device.scope === 'workspace' &&
                device.visibility === 'private' && (
                  <PrivateLockIcon title={adminGovernance?.privateLockTooltip} />
                )
              )}
              {isCurrent && (
                <Tag size={'small'} style={{ flex: 'none' }}>
                  {t('devices.currentBadge')}
                </Tag>
              )}
              {isFallback && (
                <Tooltip title={t('devices.fallbackTooltip')}>
                  <Icon
                    icon={TriangleAlertIcon}
                    size={ICON_SIZE.xs}
                    style={{ color: cssVar.colorWarning, flex: 'none' }}
                  />
                </Tooltip>
              )}
            </Flexbox>
            {metaText && (
              <span {...stylex.props(styles.metaLine)} title={metaText}>
                {metaText}
              </span>
            )}
          </Flexbox>
        </Flexbox>

        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.statusCell).className}
          gap={8}
        >
          <span
            aria-hidden
            className={stylex.props(styles.presence).className}
            style={{ background: statusDotColor }}
          />
          {statusTooltip ? <Tooltip title={statusTooltip}>{statusLabel}</Tooltip> : statusLabel}
        </Flexbox>

        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.loadCell).className}
          gap={8}
        >
          {hasLoadOrUsage ? (
            <>
              {overallLoad && loadTooltip && (
                <SingleLoadBar
                  hint={overallLoad}
                  showPeak={!adminGovernance?.cycleUsageLabel}
                  tooltip={loadTooltip}
                />
              )}
              {adminGovernance?.cycleUsageLabel && (
                <Tooltip title={adminGovernance.cycleUsageTooltip}>
                  <span {...stylex.props(styles.cycleUsage)}>
                    {adminGovernance.cycleUsageLabel}
                  </span>
                </Tooltip>
              )}
            </>
          ) : (
            <span aria-hidden {...stylex.props(styles.emptyLoadDash)}>
              —
            </span>
          )}
        </Flexbox>

        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.actionsCell).className}
          gap={8}
          justify={'flex-end'}
          onClick={(e) => e.stopPropagation()}
        >
          {device.scope === 'workspace' && device.enroller && (
            <Tooltip title={t('workspaceSetting.devices.enrolledBy', { name: enrollerName })}>
              <UserAvatar avatar={device.enroller.avatar} name={enrollerName} size={20} />
            </Tooltip>
          )}
          {menuItems.length > 0 && (
            <DropdownMenu items={menuItems} placement={'bottomRight'}>
              <ActionIcon icon={MoreVerticalIcon} size={'small'} title={tCommon('more')} />
            </DropdownMenu>
          )}
        </Flexbox>
      </div>
    );
  },
);

DeviceListRow.displayName = 'DeviceListRow';

export default DeviceListRow;
