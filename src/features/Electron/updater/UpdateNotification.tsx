import type { UpdateInfo } from '@lobechat/electron-client-ipc';
import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import {
  Button as BaseButton,
  createModal,
  cssVar as cssVarValue,
  Flexbox,
  Icon,
  Markdown,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { X } from 'lucide-react';
import React, { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { autoUpdateService } from '@/services/electron/autoUpdate';
import { rendererOtaService } from '@/services/electron/rendererOta';
import { sx } from '@/styles/sx';

import { applyCoreUpdate } from './applyCoreUpdate';
import { formatCoreVersion } from './coreVersion';
import { selectUpdateInfo } from './selectUpdateInfo';
import { useAppliedNotice } from './useAppliedNotice';
import { SwapText, useSwapPulse } from './VersionSwap';

/** Stands in for {{version}} so a translated sentence can be split around the version. */
const VERSION_SLOT = '\uE000';

const styles = stylex.create({
  installLaterCloseButton: {
    // The UA button styles that `all: unset` used to clear, written out: StyleX drops `all`.
    appearance: 'none',
    boxSizing: 'content-box',
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    font: 'inherit',
    letterSpacing: 'inherit',
    wordSpacing: 'inherit',
    textAlign: 'inherit',
    textIndent: 'inherit',
    textRendering: 'inherit',
    textShadow: 'inherit',
    textTransform: 'inherit',
    scrollbarWidth: 'auto',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',

    cursor: 'pointer',

    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',

    inlineSize: '24px',
    blockSize: '24px',
    borderRadius: '6px',

    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorText },

    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': 'none', ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '2px' },
  },

  installLaterToast: {
    position: 'fixed',
    zIndex: 1000,
    insetBlockEnd: '20px',
    insetInlineStart: '16px',

    display: 'flex',
    gap: '8px',
    alignItems: 'center',

    maxInlineSize: 'calc(100vw - 32px)',
    paddingBlock: '8px',
    /* Start the text past the corner arc so no glyph sits under the curve */
    paddingInlineStart: `calc(${cssVar.borderRadiusLG} + 4px)`,
    paddingInlineEnd: '8px',
    borderRadius: cssVar.borderRadiusLG,

    fontSize: cssVar.fontSizeSM,
    lineHeight: 1.25,
    color: cssVar.colorText,

    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadow,
  },

  releaseNote: {
    overflow: 'scroll',

    maxHeight: '300px',
    padding: '8px',
    borderRadius: '8px',

    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

interface UpdateDetailContentProps {
  updateInfo: UpdateInfo;
}

const UpdateDetailContent = memo<UpdateDetailContentProps>(({ updateInfo }) => {
  const { t: tElectron } = useTranslation('electron');
  const { close } = useModalContext();
  const [isInstalling, setIsInstalling] = useState(false);

  return (
    <Flexbox gap={12} style={{ maxWidth: 480 }}>
      <div style={{ color: cssVarValue.colorTextSecondary, fontSize: 12 }}>
        {updateInfo.version}
      </div>
      {updateInfo.releaseNotes &&
        (typeof updateInfo.releaseNotes === 'string' ? (
          <div {...stylex.props(styles.releaseNote)}>
            <Markdown>{updateInfo.releaseNotes}</Markdown>
          </div>
        ) : (
          <div {...stylex.props(styles.releaseNote)}>
            {updateInfo.releaseNotes.map((note) => (
              <Markdown key={note.version}>{note.note ?? ''}</Markdown>
            ))}
          </div>
        ))}
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <BaseButton
          onClick={() => {
            autoUpdateService.installLater();
            close();
          }}
        >
          {tElectron('updater.installLater')}
        </BaseButton>
        <BaseButton
          loading={isInstalling}
          variant={'primary'}
          onClick={() => {
            setIsInstalling(true);
            autoUpdateService.installNow();
          }}
        >
          {tElectron('updater.restartAndInstall')}
        </BaseButton>
      </Flexbox>
    </Flexbox>
  );
});

UpdateDetailContent.displayName = 'UpdateDetailContent';

const openUpdateDetailModal = (updateInfo: UpdateInfo) =>
  createModal({
    content: <UpdateDetailContent updateInfo={updateInfo} />,
    footer: null,
    maskClosable: true,
    title: t('updater.updateReady', { ns: 'electron' }),
    width: 520,
  });

export const UpdateNotification: React.FC = () => {
  const { t: tElectron } = useTranslation('electron');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [installConfirmMode, setInstallConfirmMode] = useState<
    'unconfirm' | 'installLater' | 'installNow' | null
  >('unconfirm');
  const [isInstalling, setIsInstalling] = useState(false);
  // The "updated to version" toast only shows when no pending update takes its slot
  const {
    appliedVersion,
    dismiss: dismissAppliedNotice,
    hoverHandlers: appliedToastHoverHandlers,
    setAppliedVersion,
  } = useAppliedNotice(!!updateInfo);
  const receivedUpdateEvent = useRef(false);
  const pulse = useSwapPulse(updateInfo?.version);
  const toastProps = {
    ...(pulse.className
      ? sx(styles.installLaterToast, pulse.className)
      : stylex.props(styles.installLaterToast)),
    onAnimationEnd: pulse.onAnimationEnd,
  };
  useEffect(() => {
    let active = true;
    rendererOtaService
      .getStatus()
      .then((status) => {
        if (!active || receivedUpdateEvent.current) return;
        setAppliedVersion((version) => version ?? status.appliedVersion ?? null);
        if (status.staged && status.applyMode) {
          setUpdateInfo(
            (current) =>
              current ?? {
                kind: status.applyMode === 'relaunch' ? 'core-relaunch' : 'core-reload',
                version: status.staged!,
              },
          );
        }
      })
      .catch(console.error);
    return () => {
      active = false;
    };
  }, [setAppliedVersion]);
  useWatchBroadcast('coreUpdateApplied', (version) => {
    receivedUpdateEvent.current = true;
    setAppliedVersion(version);
    setUpdateInfo((current) =>
      current?.version === version && current.kind !== 'app' ? null : current,
    );
    setIsInstalling(false);
  });
  useWatchBroadcast('coreUpdateDeferred', () => {
    setIsInstalling(false);
    toast.info(tElectron('updater.rendererUpdateDeferred'));
  });

  useWatchBroadcast('updateReady', (info) => {
    receivedUpdateEvent.current = true;
    setUpdateInfo((current) => selectUpdateInfo(current, info));
    if (info.kind === 'app' || info.kind === 'core-relaunch') setInstallConfirmMode('unconfirm');
  });

  useWatchBroadcast('updateWillInstallLater', () => {
    setInstallConfirmMode('installLater');

    setTimeout(() => setInstallConfirmMode(null), 5000);
  });

  const applyCoreUpdateNow = async (keepLoadingOnSuccess: boolean) => {
    setIsInstalling(true);
    const applied = await applyCoreUpdate(() =>
      toast.error(tElectron('updater.rendererUpdateError')),
    );
    if (!applied || !keepLoadingOnSuccess) setIsInstalling(false);
  };

  if (updateInfo?.kind === 'renderer' || updateInfo?.kind === 'core-reload') {
    const [readyBefore, readyAfter = ''] = tElectron('updater.rendererReady', {
      version: VERSION_SLOT,
    }).split(VERSION_SLOT);
    return (
      <div {...toastProps}>
        <span>
          {readyBefore}
          <SwapText text={formatCoreVersion(updateInfo.version)} />
          {readyAfter}
        </span>
        <BaseButton size={'small'} variant={'ghost'} onClick={() => setUpdateInfo(null)}>
          {tElectron('updater.ignore')}
        </BaseButton>
        <BaseButton
          loading={isInstalling}
          size={'small'}
          variant={'primary'}
          onClick={() => applyCoreUpdateNow(false)}
        >
          {tElectron('updater.upgradeNow')}
        </BaseButton>
      </div>
    );
  }

  if (updateInfo?.kind === 'core-relaunch') {
    return (
      <div {...toastProps}>
        <span>
          {tElectron('updater.updateReady')}
          {' · '}
          <SwapText text={formatCoreVersion(updateInfo.version)} />
        </span>
        <BaseButton size={'small'} variant={'ghost'} onClick={() => setUpdateInfo(null)}>
          {tElectron('updater.later')}
        </BaseButton>
        <BaseButton
          loading={isInstalling}
          size={'small'}
          variant={'primary'}
          onClick={() => applyCoreUpdateNow(true)}
        >
          {tElectron('updater.upgradeNow')}
        </BaseButton>
      </div>
    );
  }

  if (!updateInfo)
    return appliedVersion ? (
      <div {...stylex.props(styles.installLaterToast)} {...appliedToastHoverHandlers}>
        <span>
          {tElectron('updater.rendererUpdated', { version: formatCoreVersion(appliedVersion) })}
        </span>
        <BaseButton size={'small'} variant={'ghost'} onClick={dismissAppliedNotice}>
          {tElectron('updater.ignore')}
        </BaseButton>
      </div>
    ) : null;

  if (installConfirmMode === 'installLater') {
    return (
      <div {...stylex.props(styles.installLaterToast)}>
        {tElectron('updater.willInstallLater')}
        <button
          aria-label="Close"
          type="button"
          {...stylex.props(styles.installLaterCloseButton)}
          onClick={() => setInstallConfirmMode(null)}
        >
          <Icon icon={X} style={{ fontSize: 14 }} />
        </button>
      </div>
    );
  }

  if (installConfirmMode === 'unconfirm')
    return (
      <div {...toastProps}>
        <span style={{ cursor: 'pointer' }} onClick={() => openUpdateDetailModal(updateInfo)}>
          {tElectron('updater.updateReady')}
          {updateInfo?.version ? ' · ' : ''}
          {updateInfo?.version ? <SwapText text={updateInfo.version} /> : null}
        </span>
        <BaseButton
          size={'small'}
          variant={'ghost'}
          onClick={() => autoUpdateService.installLater()}
        >
          {tElectron('updater.later')}
        </BaseButton>
        <BaseButton
          loading={isInstalling}
          size={'small'}
          variant={'primary'}
          onClick={() => {
            setIsInstalling(true);
            autoUpdateService.installNow();
          }}
        >
          {tElectron('updater.upgradeNow')}
        </BaseButton>
      </div>
    );

  return null;
};
