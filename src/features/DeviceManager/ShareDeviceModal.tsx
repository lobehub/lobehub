'use client';

import type { DeviceListItem, DeviceVisibility } from '@lobechat/types';
import {
  Button,
  confirmModal,
  createModal,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- Select renders its value text span without a slot
  createStaticStyles,
  Flexbox,
  Icon,
  Select,
  Tag,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { CircleCheck, Lock, Users } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import OwnDeviceLimitUpgrade from '@/business/client/features/OwnDeviceLimitUpgrade';
import { useWorkspaceOptionLabel } from '@/business/client/hooks/useWorkspaceOptionLabel';
import { useWorkspaces } from '@/business/client/hooks/useWorkspaces';
import InlineErrorText from '@/components/InlineErrorText';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { createWorkspaceLambdaClient } from '@/libs/trpc/client';
import { densityTokens } from '@/styles/density.stylex';

import { refreshDeviceList, refreshOwnDeviceQuota } from './const';
import { type DeviceShareErrorView, getDeviceShareErrorView } from './deviceActionError';

const styles = stylex.create({
  footer: {
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: '24px',
  },
  optionHint: {
    marginInlineStart: 'auto',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  optionRow: {
    width: '100%',
    minWidth: 0,
    paddingBlock: '2px',
    fontSize: '13px',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  /* The trigger wraps the selected label in an inline valueText span, so the
     row can't stretch and right-aligned hints collapse next to the label —
     flex the wrapper so the trigger lays out like the dropdown options. */
  selectValue: css`
    > span {
      display: flex;
      flex: 1;
      min-width: 0;
    }
  `,
}));

interface ShareDeviceContentProps {
  device: DeviceListItem;
}

interface CompletionState {
  name: string;
  slug: string;
}

/**
 * Body of the "share to workspace" modal opened from a personal device row.
 * Mirrors the copy-agents-to-workspace modal: pick one target workspace +
 * visibility, share, then land on a success step with a jump to the target.
 * The share call runs under that workspace's scope via
 * `createWorkspaceLambdaClient` — the personal settings page has no active
 * workspace context to inherit.
 */
const ShareDeviceContent = memo<ShareDeviceContentProps>(({ device }) => {
  const { t: tSetting } = useTranslation(['setting', 'common']);
  const { close, setCanDismissByClickOutside } = useModalContext();
  const navigate = useWorkspaceAwareNavigate();
  const workspaces = useWorkspaces();
  const renderWorkspaceLabel = useWorkspaceOptionLabel();

  const [targetId, setTargetId] = useState<string>();
  const [visibility, setVisibility] = useState<DeviceVisibility>('private');
  const [sharing, setSharing] = useState(false);
  /** Share failure, shown above the footer buttons: the modal stays open with the chosen workspace and scope. */
  const [shareError, setShareError] = useState<DeviceShareErrorView>();
  const [step, setStep] = useState<'done' | 'select-target'>('select-target');
  const [completion, setCompletion] = useState<CompletionState>();

  // Workspaces this device already lives in — selectable targets exclude them.
  const sharedIds = useMemo(
    () => new Set((device.sharedWorkspaces ?? []).map((s) => s.workspaceId)),
    [device.sharedWorkspaces],
  );

  const targetOptions = useMemo(
    () =>
      workspaces.map((workspace) => {
        const shared = sharedIds.has(workspace.id);
        const isViewer = workspace.role === 'viewer';
        const disabled = shared || isViewer || !!workspace.lockedOut;
        return {
          disabled,
          label: (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.optionRow).className}
              gap={8}
            >
              {renderWorkspaceLabel(workspace)}
              {shared && (
                <Tag size={'small'} style={{ flex: 'none', margin: 0 }}>
                  {tSetting('devices.share.alreadyShared')}
                </Tag>
              )}
              {!shared && isViewer && (
                <span {...stylex.props(styles.optionHint)}>
                  {tSetting('devices.share.viewerHint')}
                </span>
              )}
            </Flexbox>
          ),
          title: workspace.name,
          value: workspace.id,
        };
      }),
    [workspaces, sharedIds, tSetting, renderWorkspaceLabel],
  );

  // Default to the first workspace the device can actually be shared into.
  const effectiveTargetId = targetId ?? targetOptions.find((option) => !option.disabled)?.value;

  const visibilityOptions = useMemo(
    () =>
      (
        [
          {
            desc: tSetting('workspace.general.transferScope.private.desc'),
            icon: Lock,
            label: tSetting('workspace.general.transferScope.private.label'),
            value: 'private',
          },
          {
            desc: tSetting('workspace.general.transferScope.workspace.desc'),
            icon: Users,
            label: tSetting('workspace.general.transferScope.workspace.label'),
            value: 'public',
          },
        ] as const
      ).map((item) => ({
        label: (
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.optionRow).className}
            gap={8}
          >
            <Icon icon={item.icon} />
            <Text style={{ fontSize: 13, fontWeight: 500 }}>{item.label}</Text>
            <span {...stylex.props(styles.optionHint)}>{item.desc}</span>
          </Flexbox>
        ),
        title: item.label,
        value: item.value,
      })),
    [tSetting],
  );

  const visibilityTagLabel = (value: DeviceVisibility) =>
    tSetting(
      value === 'public'
        ? 'devices.share.visibilityTag.public'
        : 'devices.share.visibilityTag.private',
    );

  const handleShare = async (confirmOverwrite?: boolean) => {
    const target = workspaces.find((w) => w.id === effectiveTargetId);
    if (!target) return;

    setShareError(undefined);
    setSharing(true);
    // Lock dismissal so the mutation can't be interrupted mid-flight.
    setCanDismissByClickOutside?.(false);
    try {
      const result = await createWorkspaceLambdaClient(
        target.id,
      ).device.shareDeviceToWorkspace.mutate({
        confirmOverwrite,
        deviceId: device.deviceId,
        visibility,
      });

      // The machine is already enrolled in this workspace (e.g. directly via
      // CLI, which the share map can't link to). Nothing was written — ask
      // before overwriting its access with the choice made here.
      if (!result.success && result.alreadyEnrolled) {
        confirmModal({
          content: tSetting('devices.share.overwriteConfirmDesc', {
            current: visibilityTagLabel(result.visibility ?? 'public'),
            next: visibilityTagLabel(visibility),
          }),
          okText: tSetting('devices.share.overwriteConfirmOk'),
          onOk: () => handleShare(true),
          title: tSetting('devices.share.overwriteConfirmTitle', { name: target.name }),
        });
        return;
      }

      refreshDeviceList();
      void refreshOwnDeviceQuota();
      setCompletion({ name: target.name, slug: target.slug });
      setStep('done');
    } catch (error) {
      console.error('[ShareDeviceModal] share failed:', error);
      setShareError(getDeviceShareErrorView(error, target.name));
    } finally {
      setSharing(false);
      setCanDismissByClickOutside?.(true);
    }
  };

  const goToTarget = () => {
    if (!completion) return;

    // The global modal host sits outside Electron's tab routers. Route through
    // the active tab and preserve the explicitly selected workspace destination.
    navigate(`/${completion.slug}/settings/devices`, { escape: true });
    close();
  };

  if (step === 'done' && completion) {
    return (
      <Flexbox align={'center'} gap={20} justify={'center'} padding={48}>
        <Flexbox align={'center'} gap={12}>
          <Icon color={cssVar.colorSuccess} icon={CircleCheck} size={ICON_DISPLAY_SIZE.sm} />
          <Text weight={500}>{tSetting('devices.share.success', { name: completion.name })}</Text>
        </Flexbox>
        <Flexbox horizontal gap={8}>
          <Button onClick={close}>{tSetting('devices.share.done')}</Button>
          <Button variant={'primary'} onClick={goToTarget}>
            {tSetting('devices.share.goToTarget', { name: completion.name })}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  }

  return (
    <Flexbox>
      <Flexbox gap={16} padding={24}>
        <Text style={{ fontSize: 13 }} type={'secondary'}>
          {tSetting('devices.share.modalDesc')}
        </Text>

        {workspaces.length === 0 ? (
          <Flexbox align={'center'} justify={'center'} paddingBlock={24}>
            <Text fontSize={12} type={'secondary'}>
              {tSetting('devices.share.empty')}
            </Text>
          </Flexbox>
        ) : (
          <>
            <Flexbox gap={6}>
              <Text style={{ fontSize: 13, fontWeight: 500 }}>
                {tSetting('devices.share.targetLabel')}
              </Text>
              <Select
                showSearch
                classNames={{ value: fallback.selectValue }}
                options={targetOptions}
                placeholder={tSetting('devices.share.selectPlaceholder')}
                style={{ width: '100%' }}
                value={effectiveTargetId}
                onChange={(value) => {
                  setTargetId(value as string);
                  setShareError(undefined);
                }}
              />
            </Flexbox>

            <Flexbox gap={6}>
              <Text style={{ fontSize: 13, fontWeight: 500 }}>
                {tSetting('workspace.general.transferScope.title')}
              </Text>
              <Select
                classNames={{ value: fallback.selectValue }}
                options={visibilityOptions}
                style={{ width: '100%' }}
                value={visibility}
                onChange={(value) => setVisibility(value as DeviceVisibility)}
              />
            </Flexbox>
          </>
        )}
      </Flexbox>

      {shareError && (
        <Flexbox align={'flex-start'} gap={8} paddingBlock={'0 12px'} paddingInline={24}>
          <InlineErrorText detail={shareError.detail}>{shareError.summary}</InlineErrorText>
          {shareError.ownDeviceLimitScope && (
            <OwnDeviceLimitUpgrade scope={shareError.ownDeviceLimitScope} />
          )}
        </Flexbox>
      )}

      <Flexbox
        horizontal
        className={stylex.props(styles.footer).className}
        gap={8}
        justify={'space-between'}
      >
        <Button disabled={sharing} onClick={close}>
          {tSetting('cancel', { ns: 'common' })}
        </Button>
        <Button
          disabled={!effectiveTargetId}
          loading={sharing}
          variant={'primary'}
          onClick={() => handleShare()}
        >
          {tSetting('devices.share.confirm')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

ShareDeviceContent.displayName = 'ShareDeviceContent';

export const openShareDeviceModal = (device: DeviceListItem) =>
  createModal({
    content: <ShareDeviceContent device={device} />,
    footer: null,
    maskClosable: false,
    styles: {
      content: { padding: 0 },
    },
    title: t('devices.share.modalTitle', { ns: 'setting' }),
    width: 'min(92vw, 520px)',
  });
