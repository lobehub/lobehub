'use client';

import { DOWNLOAD_URL } from '@lobechat/const';
import type { DeviceScope, DeviceVisibility } from '@lobechat/types';
import { Button, Flexbox, Icon, Tabs, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CircleCheckIcon,
  DownloadIcon,
  KeyRoundIcon,
  MonitorDownIcon,
  ShieldCheckIcon,
  TerminalIcon,
} from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import CommandLine from '@/components/CommandLine';
import ImperativeModal from '@/components/ImperativeModal';
import { lambdaClient } from '@/libs/trpc/client';
import { densityTokens } from '@/styles/density.stylex';

import OwnDeviceLimitGate from './OwnDeviceLimitGate';
import { isOwnDeviceQuotaFull, useOwnDeviceQuota } from './useOwnDeviceQuota';

const styles = stylex.create({
  footer: {
    marginBlockStart: '4px',
    paddingBlockStart: densityTokens['--lobe-density-card-padding'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    fontSize: '12px',
  },
  index: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    borderRadius: '50%',
    fontSize: cssVar.fontSizeSM,
    fontWeight: 600,
    color: cssVar.colorPrimary,
    backgroundColor: cssVar.colorPrimaryBg,
    backgroundImage: 'none',
  },
  line: {
    flex: '1',
    width: '1px',
    marginBlockStart: '4px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  slotFreedBanner: {
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorSuccessBorder,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorSuccessBg,
    backgroundImage: 'none',
  },
});

interface StepProps {
  children?: React.ReactNode;
  desc?: string;
  index: number;
  last?: boolean;
  title: string;
}

const Step = memo<StepProps>(({ index, title, desc, children, last }) => (
  <Flexbox horizontal gap={16}>
    <Flexbox align={'center'}>
      <span {...stylex.props(styles.index)}>{index}</span>
      {!last && <span {...stylex.props(styles.line)} />}
    </Flexbox>
    <Flexbox flex={1} gap={4} style={{ paddingBlockEnd: last ? 0 : 24 }}>
      <Text weight={500}>{title}</Text>
      {desc && (
        <Text color={cssVar.colorTextTertiary} lineHeight={1.6}>
          {desc}
        </Text>
      )}
      {children && <div style={{ marginBlockStart: 12 }}>{children}</div>}
    </Flexbox>
  </Flexbox>
));

interface DeviceConnectModalProps {
  initialTab?: 'cli' | 'desktop';
  onClose: () => void;
  open: boolean;
  scope: DeviceScope;
  /**
   * Workspace scope only: which pool the wizard enrolls into. The CLI enrolls
   * private (enroller-only) by default, so 'public' appends `--public` to the
   * connect command to register into the shared pool (the settings page passes
   * the active tab here).
   */
  visibility?: DeviceVisibility;
}

/**
 * Device enrollment wizard, shared by the personal and workspace device pages.
 * - Personal: Desktop (auto-connect) + CLI tabs.
 * - Workspace: CLI-only (shared machines are headless), and the connect step
 *   carries the `--workspace <id>` flag that routes the device to the workspace
 *   principal (plus `--public` when enrolling from the Workspace tab — the CLI
 *   defaults to a private enrollment). Member+ on the server.
 */
const DeviceConnectModal = memo<DeviceConnectModalProps>(
  ({ onClose, open, initialTab, scope, visibility }) => {
    const { t } = useTranslation('setting');
    const workspaceId = useActiveWorkspaceId();
    const isWorkspace = scope === 'workspace';
    const quotaScope = isWorkspace ? 'workspace' : 'personal';
    // Only collaborative public workspace devices consume the workspace cap;
    // enrolling a private workspace device is never blocked by quota.
    const quotaApplies = !isWorkspace || visibility === 'public';

    const { data: quota } = useOwnDeviceQuota(quotaScope, open && quotaApplies, {
      // Refresh promptly when returning from a checkout tab or plans modal.
      focusThrottleInterval: 5_000,
    });
    const isFull = quotaApplies && isOwnDeviceQuotaFull(quota);

    const [active, setActive] = useState<'cli' | 'desktop'>(initialTab ?? 'desktop');
    const [slotFreed, setSlotFreed] = useState(false);
    useEffect(() => {
      if (open) {
        setActive(isWorkspace ? 'cli' : (initialTab ?? 'desktop'));
      } else {
        setSlotFreed(false);
      }
    }, [open, initialTab, isWorkspace]);

    // A one-time pairing code turns the sign-in step into a single pasteable command, so a
    // headless machine — or an agent following one prompt — signs in without a browser.
    const [pairing, setPairing] = useState<{ code: string; expiresIn: number }>();
    const [pairingLoading, setPairingLoading] = useState(false);
    const [pairingError, setPairingError] = useState(false);
    useEffect(() => {
      if (!open) {
        setPairing(undefined);
        setPairingError(false);
      }
    }, [open]);

    const generatePairingCode = useCallback(async () => {
      setPairingLoading(true);
      setPairingError(false);
      try {
        setPairing(await lambdaClient.auth.createCliPairingCode.mutate());
      } catch {
        setPairingError(true);
      } finally {
        setPairingLoading(false);
      }
    }, []);

    const connectCommand = isWorkspace
      ? `lh connect --workspace ${workspaceId ?? '<workspace-id>'}${
          visibility === 'public' ? ' --public' : ''
        } --daemon`
      : 'lh connect --daemon';

    const cliSteps = (
      <Flexbox>
        <Step index={1} title={t('devices.connectWizard.cli.installTitle')}>
          <CommandLine command={'npm install -g @lobehub/cli'} />
        </Step>
        <Step
          desc={t('devices.connectWizard.cli.loginDesc')}
          index={2}
          title={t('devices.connectWizard.cli.loginTitle')}
        >
          <Flexbox gap={8}>
            <CommandLine command={pairing ? `lh login --pair ${pairing.code}` : 'lh login'} />
            {pairing ? (
              <Text color={cssVar.colorTextTertiary} fontSize={12}>
                {t('devices.connectWizard.cli.pairDesc', {
                  minutes: Math.max(1, Math.round(pairing.expiresIn / 60)),
                })}
              </Text>
            ) : (
              <Flexbox horizontal align={'center'} gap={8}>
                <Button
                  icon={<Icon icon={KeyRoundIcon} />}
                  loading={pairingLoading}
                  size={'small'}
                  onClick={generatePairingCode}
                >
                  {t('devices.connectWizard.cli.pairButton')}
                </Button>
                {pairingError && (
                  <Text fontSize={12} type={'danger'}>
                    {t('devices.connectWizard.cli.pairError')}
                  </Text>
                )}
              </Flexbox>
            )}
          </Flexbox>
        </Step>
        <Step
          last
          index={3}
          title={t('devices.connectWizard.cli.connectTitle')}
          desc={
            isWorkspace
              ? t(
                  visibility === 'private'
                    ? 'workspaceSetting.devices.enrollPrivateDesc'
                    : 'workspaceSetting.devices.enrollDesc',
                )
              : t('devices.connectWizard.cli.connectDesc')
          }
        >
          <CommandLine command={connectCommand} />
        </Step>
      </Flexbox>
    );

    const wizardContent = (
      <Flexbox gap={20}>
        {!isWorkspace && !isFull && (
          <Text color={cssVar.colorTextTertiary}>{t('devices.connectWizard.subtitle')}</Text>
        )}

        {isWorkspace ? null : (
          <Tabs
            activeKey={active}
            items={[
              {
                icon: <Icon icon={MonitorDownIcon} />,
                key: 'desktop',
                label: t('devices.connectWizard.method.desktop'),
              },
              {
                icon: <Icon icon={TerminalIcon} />,
                key: 'cli',
                label: t('devices.connectWizard.method.cli'),
              },
            ]}
            styles={{
              list: { display: 'flex', width: '100%' },
              tab: { flex: 1 },
            }}
            onChange={(key) => setActive(key as 'cli' | 'desktop')}
          />
        )}

        {!isWorkspace && active === 'desktop' ? (
          <Flexbox>
            <Step
              desc={t('devices.connectWizard.desktop.step1Desc')}
              index={1}
              title={t('devices.connectWizard.desktop.step1')}
            >
              <a href={DOWNLOAD_URL.default} rel="noreferrer" target="_blank">
                <Button
                  icon={<Icon icon={DownloadIcon} />}
                  variant={isFull ? 'outline' : 'primary'}
                >
                  {t('devices.connectWizard.desktop.downloadLink')}
                </Button>
              </a>
            </Step>
            <Step
              desc={t('devices.connectWizard.desktop.step2Desc')}
              index={2}
              title={t('devices.connectWizard.desktop.step2')}
            />
            <Step
              last
              desc={t('devices.connectWizard.desktop.step3Desc')}
              index={3}
              title={t('devices.connectWizard.desktop.step3')}
            />
          </Flexbox>
        ) : (
          cliSteps
        )}
      </Flexbox>
    );

    return (
      <ImperativeModal
        footer={null}
        open={open}
        width={560}
        title={
          isWorkspace
            ? t(
                visibility === 'private'
                  ? 'workspaceSetting.devices.connectTitlePrivate'
                  : 'workspaceSetting.devices.connectTitlePublic',
              )
            : t('devices.connectWizard.title')
        }
        onCancel={onClose}
      >
        <Flexbox gap={20}>
          {isFull ? (
            <OwnDeviceLimitGate
              connectSteps={wizardContent}
              count={quota.count}
              limit={quota.limit}
              scope={quotaScope}
              onSlotFreed={() => setSlotFreed(true)}
            />
          ) : (
            <>
              {slotFreed && quota && quota.limit !== null && (
                <Flexbox
                  horizontal
                  align={'center'}
                  className={stylex.props(styles.slotFreedBanner).className}
                  gap={8}
                >
                  <Icon color={cssVar.colorSuccess} icon={CircleCheckIcon} />
                  <Text fontSize={13}>
                    {t('devices.ownQuota.gate.slotFreed', {
                      count: quota.count,
                      limit: quota.limit,
                    })}
                  </Text>
                </Flexbox>
              )}
              {wizardContent}
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(styles.footer).className}
                gap={8}
              >
                <Icon icon={ShieldCheckIcon} style={{ color: cssVar.colorTextTertiary }} />
                <Text color={cssVar.colorTextTertiary} fontSize={12}>
                  {t('devices.connectWizard.footer')}
                </Text>
              </Flexbox>
            </>
          )}
        </Flexbox>
      </ImperativeModal>
    );
  },
);

DeviceConnectModal.displayName = 'DeviceConnectModal';

export default DeviceConnectModal;
