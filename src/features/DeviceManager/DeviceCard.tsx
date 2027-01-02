'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isCodingPlanDevice } from '@lobechat/types';
import { deviceClientKinds } from '@lobechat/utils/deviceLabel';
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
import PairingTag from '@/features/DeviceStreaming/Pairing/PairingTag';

import { SingleLoadBar } from './DeviceLoadBar';
import { getDeviceIcon } from './getDeviceIcon';
import { CodingPlanDeviceBadge } from './ManagedDeviceBadge';
import { useDeviceItemModel } from './useDeviceItemModel';

const styles = stylex.create({
  body: { paddingBlock: '16px', paddingInline: '20px' },
  card: {
    cursor: 'pointer',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    transition: {
      'default': 'border-color 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
  },
  cardReadOnly: {
    cursor: 'default',
    borderColor: cssVar.colorBorderSecondary,
  },
  cycleUsage: {
    flex: 'none',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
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
  hostname: {
    overflow: 'hidden',
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  iconTile: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '48px',
    height: '48px',
    borderRadius: '12px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  presence: { flex: 'none', width: '8px', height: '8px', borderRadius: '50%' },
});

interface DeviceCardProps {
  /** Workspace admin governance metadata & limited actions for managed cloud devices. */
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  device: DeviceListItem;
  /** Id fragment shown beside the name when another device shares it. */
  idFragment?: string;
  isCurrent?: boolean;
  /** Open this device's detail page (omitted for admin governance-only private devices). */
  onOpen?: () => void;
}

const DeviceCard = memo<DeviceCardProps>(
  ({ adminGovernance, device, idFragment, isCurrent, onOpen }) => {
    const cardRef = useRef<HTMLDivElement>(null);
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
      containerRef: cardRef,
      device,
      isCurrent,
    });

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

    return (
      <div
        {...stylex.props(styles.card, isGovernanceOnly && styles.cardReadOnly)}
        data-governance-only={isGovernanceOnly ? 'true' : undefined}
        ref={cardRef}
        role={onOpen ? 'link' : undefined}
        tabIndex={onOpen ? 0 : undefined}
        onClick={onOpen}
        onKeyDown={
          onOpen
            ? (e) => {
                // Native link keyboard semantics for the div-as-link card. Only the
                // card itself — keys inside the action menu stay with the menu.
                if (e.key === 'Enter' && e.target === e.currentTarget) {
                  e.preventDefault();
                  onOpen();
                }
              }
            : undefined
        }
      >
        <Flexbox className={stylex.props(styles.body).className}>
          <Flexbox horizontal align={'center'} gap={16}>
            <div {...stylex.props(styles.iconTile)}>
              {isManaged ? (
                <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
              ) : (
                getDeviceIcon(device.platform, ICON_SIZE.xl)
              )}
            </div>

            <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
              <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
                <Text ellipsis fontSize={16} weight={600}>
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
              </Flexbox>
              <Flexbox
                horizontal
                align={'center'}
                gap={6}
                style={{ minWidth: 0, overflow: 'hidden' }}
              >
                {platformLabel && !isGovernanceOnly && (
                  <Text fontSize={13} style={{ flex: 'none' }} type={'secondary'}>
                    {platformLabel}
                  </Text>
                )}
                {deviceClientKinds(device).map((kind) => (
                  <Tag key={kind} size={'small'} style={{ flex: 'none' }}>
                    {kind}
                  </Tag>
                ))}
                {managedSpecLabel && (
                  <Text
                    ellipsis
                    fontSize={13}
                    style={{ fontVariantNumeric: 'tabular-nums', minWidth: 0 }}
                    type={'secondary'}
                  >
                    {managedSpecLabel}
                  </Text>
                )}
                {!isManaged && hasDistinctHostname && device.hostname && (
                  <span {...stylex.props(styles.hostname)} title={device.hostname}>
                    {device.hostname}
                  </span>
                )}
                {idFragment && (
                  <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
                    #{idFragment}
                  </Text>
                )}
                {isCurrent && (
                  <Tag size={'small'} style={{ flex: 'none' }}>
                    {t('devices.currentBadge')}
                  </Tag>
                )}
                <PairingTag device={device} isCurrent={isCurrent} />
                {device.scope === 'workspace' && device.sharedFromPersonal && (
                  // Member-shared machine (vs directly enrolled infra) — mirrors the
                  // "Shared by {name}" tag on workspace connectors/credentials.
                  <Tag size={'small'} style={{ flex: 'none' }}>
                    {t('devices.share.sharedByTag', { name: enrollerName })}
                  </Tag>
                )}
                {device.scope === 'personal' && !!device.sharedWorkspaces?.length && (
                  // At-a-glance "this machine also lives in N workspaces" marker;
                  // the per-workspace list (and revoke) sits on the detail page.
                  <Tag size={'small'} style={{ flex: 'none' }}>
                    {t('devices.share.badge', { count: device.sharedWorkspaces.length })}
                  </Tag>
                )}
                {isFallback && (
                  <Tooltip title={t('devices.fallbackTooltip')}>
                    <Tag icon={<Icon icon={TriangleAlertIcon} />} size={'small'}>
                      {t('devices.fallbackBadge')}
                    </Tag>
                  </Tooltip>
                )}
              </Flexbox>
            </Flexbox>

            <Flexbox
              horizontal
              align={'center'}
              gap={8}
              style={{ flex: 'none' }}
              onClick={(e) => e.stopPropagation()}
            >
              {device.scope === 'workspace' && device.enroller && (
                // Enroller avatar — the at-a-glance "who put this here" answer for
                // shared workspace pools. Hidden in personal scope (always the
                // caller) and for ghost rows (no row yet).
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
          </Flexbox>
        </Flexbox>

        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.footer).className}
          gap={12}
          justify={'space-between'}
        >
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
            <span
              aria-hidden
              className={stylex.props(styles.presence).className}
              style={{ background: statusDotColor }}
            />
            {statusTooltip ? <Tooltip title={statusTooltip}>{statusLabel}</Tooltip> : statusLabel}
          </Flexbox>
          <Flexbox horizontal align={'center'} gap={10} style={{ flex: 'none' }}>
            {adminGovernance?.cycleUsageLabel && (
              <Tooltip title={adminGovernance.cycleUsageTooltip}>
                <span {...stylex.props(styles.cycleUsage)}>{adminGovernance.cycleUsageLabel}</span>
              </Tooltip>
            )}
            {overallLoad && loadTooltip && (
              <SingleLoadBar hint={overallLoad} tooltip={loadTooltip} />
            )}
          </Flexbox>
        </Flexbox>
      </div>
    );
  },
);

DeviceCard.displayName = 'DeviceCard';

export default DeviceCard;
