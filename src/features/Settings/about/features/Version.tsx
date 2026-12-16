import { BRANDING_NAME } from '@lobechat/business-const';
import {
  getElectronIpc,
  type UpdaterState,
  useWatchBroadcast,
} from '@lobechat/electron-client-ipc';
import { Block, Button, Flexbox, Tag, toast, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProductLogo } from '@/components/Branding';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { CHANGELOG_URL, DOWNLOAD_URL, MANUAL_UPGRADE_URL, OFFICIAL_SITE } from '@/const/url';
import { CURRENT_VERSION } from '@/const/version';
import { applyCoreUpdate } from '@/features/Electron/updater/applyCoreUpdate';
import { formatCoreVersion } from '@/features/Electron/updater/coreVersion';
import { useStagedCoreUpdate } from '@/features/Electron/updater/useStagedCoreUpdate';
import { useNewVersion } from '@/features/User/UserPanel/useNewVersion';
import { autoUpdateService } from '@/services/electron/autoUpdate';
import { rendererOtaService } from '@/services/electron/rendererOta';
import { useGlobalStore } from '@/store/global';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';
import {
  advanceDevDockClickSequence,
  INITIAL_DEV_DOCK_CLICK_SEQUENCE,
  toggleDevDockUnlocked,
} from '@/utils/devDockUnlock';

import { APP_VERSION } from './appVersion';
import { formatOtaVersionLabel, getDisplayedOtaVersion } from './otaVersion';

const OtaVersionTag = memo(() => {
  const [otaVersion, setOtaVersion] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    rendererOtaService
      .getStatus()
      .then((status) => {
        if (active) setOtaVersion((version) => version ?? getDisplayedOtaVersion(status));
      })
      .catch(console.error);
    return () => {
      active = false;
    };
  }, []);
  useWatchBroadcast('coreUpdateApplied', setOtaVersion);

  if (!otaVersion) return null;
  return <Tag style={{ minWidth: 60 }}>{formatOtaVersionLabel(otaVersion)}</Tag>;
});

OtaVersionTag.displayName = 'OtaVersionTag';

const styles = stylex.create({ logo: { borderRadius: `calc(${cssVar.borderRadiusLG} * 2)` } });

const Version = memo<{ mobile?: boolean }>(({ mobile }) => {
  const hasNewVersion = useNewVersion();
  const [latestVersion, serverVersion, useCheckServerVersion, useCheckLatestVersion] =
    useGlobalStore((s) => [
      s.latestVersion,
      s.serverVersion,
      s.useCheckServerVersion,
      s.useCheckLatestVersion,
    ]);
  const { t } = useTranslation(['common', 'setting', 'electron']);

  useCheckServerVersion();

  // Read the shared latest-version check state (deduped by key, no extra fetch)
  // so a failed update check can surface a retry instead of silently rendering
  // nothing — which is indistinguishable from "up to date".
  const { enableCheckUpdates } = useServerConfigStore(featureFlagsSelectors);
  const canAccessDevDock = useServerConfigStore((s) => s.canAccessDevDock);
  const devDockClickSequence = useRef(INITIAL_DEV_DOCK_CLICK_SEQUENCE);
  const {
    error: updateCheckError,
    isValidating: isCheckingUpdate,
    mutate: recheckUpdate,
  } = useCheckLatestVersion(enableCheckUpdates);

  const showServerVersion = serverVersion && serverVersion !== CURRENT_VERSION;
  const isDesktop = useMemo(() => !!getElectronIpc(), []);

  const [updaterState, setUpdaterState] = useState<UpdaterState>({ stage: 'idle' });
  const [buildChannel, setBuildChannel] = useState<string | null>(null);
  const stagedCoreUpdate = useStagedCoreUpdate(isDesktop);
  const [isApplyingCoreUpdate, setIsApplyingCoreUpdate] = useState(false);

  useEffect(() => {
    if (!isDesktop) return;
    autoUpdateService.getUpdaterState().then(setUpdaterState);
  }, [isDesktop]);

  useEffect(() => {
    if (!isDesktop) return;
    autoUpdateService.getBuildChannel().then(setBuildChannel);
  }, [isDesktop]);

  useWatchBroadcast('updaterStateChanged', (state: UpdaterState) => {
    setUpdaterState(state);
  });

  useWatchBroadcast('coreUpdateDeferred', () => setIsApplyingCoreUpdate(false));

  const applyStagedCoreUpdate = async () => {
    setIsApplyingCoreUpdate(true);
    // On success the app relaunches or the window reloads, so keep the loading state.
    const applied = await applyCoreUpdate(() =>
      toast.error(t('updater.rendererUpdateError', { ns: 'electron' })),
    );
    if (!applied) setIsApplyingCoreUpdate(false);
  };

  const devDockGestureEnabled = import.meta.env.PROD && canAccessDevDock;

  const handleVersionClick = () => {
    if (!devDockGestureEnabled) return;

    const result = advanceDevDockClickSequence(devDockClickSequence.current, Date.now());
    devDockClickSequence.current = result.sequence;
    if (result.completed) toggleDevDockUnlocked();
  };

  const renderUpdateButton = () => {
    if (!isDesktop) {
      if (hasNewVersion) {
        return (
          <a href={MANUAL_UPGRADE_URL} rel="noreferrer" style={{ flex: 1 }} target="_blank">
            <Button block={mobile} variant={'primary'}>
              {t('upgradeVersion.action')}
            </Button>
          </a>
        );
      }
      // A failed update check must not read as "up to date" — offer a retry.
      if (updateCheckError) {
        return (
          <Button block={mobile} loading={isCheckingUpdate} onClick={() => recheckUpdate()}>
            {t('checkForUpdates')}
          </Button>
        );
      }
      return null;
    }

    const { stage, progress } = updaterState;

    // The shell updater only knows full app releases: once it settles on
    // "up to date" (or fails, or cannot self-update), a downloaded core OTA
    // update is still pending and must not be hidden behind "Already Up to Date".
    // An in-flight or downloaded app release still takes precedence.
    if (
      stagedCoreUpdate &&
      stage !== 'checking' &&
      stage !== 'downloading' &&
      stage !== 'downloaded'
    ) {
      return (
        <Button
          block={mobile}
          loading={isApplyingCoreUpdate}
          variant="primary"
          onClick={() => void applyStagedCoreUpdate()}
        >
          {stagedCoreUpdate.applyMode === 'relaunch'
            ? t('restartToUpdate')
            : t('updater.upgradeNow', { ns: 'electron' })}
        </Button>
      );
    }

    switch (stage) {
      case 'checking': {
        return (
          <Button loading block={mobile}>
            {t('checkForUpdates')}
          </Button>
        );
      }
      case 'downloading': {
        const percent = progress ? Math.round(progress.percent) : 0;
        return (
          <Button loading block={mobile}>
            {t('downloadingUpdate', { percent })}
          </Button>
        );
      }
      case 'downloaded': {
        return (
          <Button
            block={mobile}
            variant="primary"
            onClick={() => void autoUpdateService.installNow()}
          >
            {t('restartToUpdate')}
          </Button>
        );
      }
      case 'latest': {
        return (
          <Button disabled block={mobile}>
            {t('alreadyUpToDate')}
          </Button>
        );
      }
      // snap / tar.gz / a runtime-less AppImage cannot replace themselves, so the
      // only honest action is sending the user to a fresh build.
      case 'unsupported': {
        return (
          <Tooltip title={t('updateUnsupported.desc')}>
            <a href={DOWNLOAD_URL.default} rel="noreferrer" style={{ flex: 1 }} target="_blank">
              <Button block={mobile}>{t('updateUnsupported.action')}</Button>
            </a>
          </Tooltip>
        );
      }
      default: {
        return (
          <Button block={mobile} onClick={() => void autoUpdateService.checkUpdate()}>
            {t('checkForUpdates')}
          </Button>
        );
      }
    }
  };

  return (
    <Flexbox
      align={mobile ? 'stretch' : 'center'}
      gap={16}
      horizontal={!mobile}
      justify={'space-between'}
      width={'100%'}
    >
      <Flexbox horizontal align={'center'} flex={'none'} gap={16}>
        <a href={OFFICIAL_SITE} rel="noreferrer" target="_blank">
          <Block
            clickable
            align={'center'}
            className={stylex.props(styles.logo).className}
            height={64}
            justify={'center'}
            width={64}
          >
            <ProductLogo size={ICON_DISPLAY_SIZE.lg} />
          </Block>
        </a>
        <Flexbox align={'flex-start'} gap={6}>
          <div style={{ fontSize: 18, fontWeight: 'bolder' }}>{BRANDING_NAME}</div>
          <Flexbox gap={6} horizontal={!mobile}>
            <Tag
              style={{ cursor: devDockGestureEnabled ? 'pointer' : 'default' }}
              onClick={handleVersionClick}
            >
              v{APP_VERSION}
            </Tag>

            {isDesktop && <OtaVersionTag />}

            {buildChannel && buildChannel !== 'stable' && (
              <Tag color={'gold'}>
                {t(`setting:tab.advanced.updateChannel.${buildChannel}`, {
                  defaultValue: buildChannel.charAt(0).toUpperCase() + buildChannel.slice(1),
                })}
              </Tag>
            )}
            {showServerVersion && (
              <Tag>{t('upgradeVersion.serverVersion', { version: `v${serverVersion}` })}</Tag>
            )}
            {hasNewVersion && (
              <Tag color={'info'}>
                {t('upgradeVersion.newVersion', { version: `v${latestVersion}` })}
              </Tag>
            )}
            {stagedCoreUpdate && (
              <Tag color={'info'}>
                {t('upgradeVersion.newVersion', {
                  version: formatCoreVersion(stagedCoreUpdate.version),
                })}
              </Tag>
            )}
          </Flexbox>
        </Flexbox>
      </Flexbox>
      <Flexbox horizontal flex={mobile ? 1 : undefined} gap={8}>
        <a href={CHANGELOG_URL} rel="noreferrer" style={{ flex: 1 }} target="_blank">
          <Button block={mobile}>{t('changelog')}</Button>
        </a>
        {renderUpdateButton()}
      </Flexbox>
    </Flexbox>
  );
});

export default Version;
