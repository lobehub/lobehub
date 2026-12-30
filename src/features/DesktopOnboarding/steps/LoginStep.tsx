'use client';

import { type AuthorizationPhase, type AuthorizationProgress } from '@lobechat/electron-client-ipc';
import {
  AUTHORIZATION_LOCAL_NETWORK_DENIED,
  useWatchBroadcast,
} from '@lobechat/electron-client-ipc';
import { Alert, Button, Center, cssVar, Divider, Flexbox, Icon, Input, Text } from '@lobehub/ui';
import { Cloud, LogOutIcon, Server, Undo2Icon } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { OFFICIAL_SITE } from '@/const/url';
import { isDesktop } from '@/const/version';
import UserInfo from '@/features/User/UserInfo';
import { useIMECompositionEvent } from '@/hooks/useIMECompositionEvent';
import { useSignOut } from '@/hooks/useSignOut';
import { remoteServerService } from '@/services/electron/remoteServer';
import { electronSystemService } from '@/services/electron/system';
import { useElectronStore } from '@/store/electron';
import { setDesktopAutoOidcFirstOpenHandled } from '@/utils/electron/autoOidc';

import LobeMessage from '../components/LobeMessage';
import LocalNetworkDenied from '../components/LocalNetworkDenied';

const LEGACY_LOCAL_DB_MIGRATION_GUIDE_URL = urlJoin(
  OFFICIAL_SITE,
  '/docs/usage/migrate-from-local-database',
);

// Login method type
type LoginMethod = 'cloud' | 'selfhost';

// Login status type
type LoginStatus = 'idle' | 'loading' | 'success' | 'error';

const authorizationPhaseI18nKeyMap: Record<AuthorizationPhase, string> = {
  browser_opened: 'screen5.auth.phase.browserOpened',
  cancelled: 'screen5.actions.cancel',
  verifying: 'screen5.auth.phase.verifying',
  waiting_for_auth: 'screen5.auth.phase.waitingForAuth',
};

const loginMethodMetas = {
  cloud: {
    descriptionKey: 'screen5.methods.cloud.description',
    icon: Cloud,
    id: 'cloud' as LoginMethod,
    nameKey: 'screen5.methods.cloud.name',
  },
  selfhost: {
    descriptionKey: 'screen5.methods.selfhost.description',
    icon: Server,
    id: 'selfhost' as LoginMethod,
    nameKey: 'screen5.methods.selfhost.name',
  },
} as const satisfies Record<LoginMethod, unknown>;

// `status` hosts render this step as a connection panel for already-signed-in users,
// where the wizard's "back" and "next" have no meaning.
type LoginStepMode = 'onboarding' | 'status';

interface LoginStepProps {
  mode?: LoginStepMode;
  onBack: () => void;
  onNext: () => void;
}

const LoginStep = memo<LoginStepProps>(({ mode = 'onboarding', onBack, onNext }) => {
  const { t } = useTranslation('desktop-onboarding');
  const [endpoint, setEndpoint] = useState('');
  const [cloudLoginStatus, setCloudLoginStatus] = useState<LoginStatus>('idle');
  const [authProgress, setAuthProgress] = useState<AuthorizationProgress | null>(null);
  const [selfhostLoginStatus, setSelfhostLoginStatus] = useState<LoginStatus>('idle');
  const [pendingLoginMethod, setPendingLoginMethod] = useState<LoginMethod | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [showEndpoint, setShowEndpoint] = useState(false);
  const [hasLegacyLocalDb, setHasLegacyLocalDb] = useState(false);
  const [localRemainingSeconds, setLocalRemainingSeconds] = useState<number | null>(null);
  const { compositionProps, isComposingRef } = useIMECompositionEvent();

  const [
    dataSyncConfig,
    isConnectingServer,
    remoteServerSyncError,
    useDataSyncConfig,
    connectRemoteServer,
    refreshServerConfig,
    clearRemoteServerSyncError,
  ] = useElectronStore((s) => [
    s.dataSyncConfig,
    s.isConnectingServer,
    s.remoteServerSyncError,
    s.useDataSyncConfig,
    s.connectRemoteServer,
    s.refreshServerConfig,
    s.clearRemoteServerSyncError,
  ]);

  const signOut = useSignOut();

  useDataSyncConfig();

  useEffect(() => {
    if (!isDesktop) return;

    let mounted = true;
    electronSystemService
      .hasLegacyLocalDb()
      .then((value) => {
        if (mounted) setHasLegacyLocalDb(value);
      })
      .catch(() => undefined);

    return () => {
      mounted = false;
    };
  }, []);

  const isCloudAuthed = !!dataSyncConfig?.active && dataSyncConfig.storageMode === 'cloud';
  const isSelfHostAuthed = !!dataSyncConfig?.active && dataSyncConfig.storageMode === 'selfHost';
  const authorizedLoginMethod: LoginMethod | null = isCloudAuthed
    ? 'cloud'
    : isSelfHostAuthed
      ? 'selfhost'
      : null;
  const isSelfHostEndpointVerified =
    isSelfHostAuthed &&
    !!endpoint.trim() &&
    endpoint.trim() === (dataSyncConfig?.remoteServerUrl ?? '');

  const statusSuccessLoginMethod: LoginMethod | null =
    cloudLoginStatus === 'success' && selfhostLoginStatus === 'success'
      ? (pendingLoginMethod ?? authorizedLoginMethod)
      : cloudLoginStatus === 'success'
        ? 'cloud'
        : selfhostLoginStatus === 'success'
          ? 'selfhost'
          : null;
  const hasLocalLoginResult = cloudLoginStatus !== 'idle' || selfhostLoginStatus !== 'idle';

  const successLoginMethod =
    statusSuccessLoginMethod ??
    (!hasLocalLoginResult && !pendingLoginMethod ? authorizedLoginMethod : null);

  // Determine if user can proceed (either method succeeding is sufficient)
  const canStart = () => {
    return !!successLoginMethod;
  };

  // Handle cloud login
  const handleCloudLogin = async () => {
    if (!isDesktop) {
      setRemoteError(t('screen5.errors.desktopOnlyOidc'));
      setCloudLoginStatus('error');
      return;
    }

    setRemoteError(null);
    clearRemoteServerSyncError();
    setPendingLoginMethod('cloud');
    setCloudLoginStatus('loading');
    setSelfhostLoginStatus('idle');
    setDesktopAutoOidcFirstOpenHandled();
    await connectRemoteServer({
      remoteServerUrl: dataSyncConfig?.remoteServerUrl,
      storageMode: 'cloud',
    });
  };

  // Handle self-hosted server connection
  const handleSelfhostConnect = async () => {
    if (!isDesktop) {
      setRemoteError(t('screen5.errors.desktopOnlyOidc'));
      setSelfhostLoginStatus('error');
      return;
    }

    const url = endpoint.trim();
    if (!url) return;

    setRemoteError(null);
    clearRemoteServerSyncError();
    setPendingLoginMethod('selfhost');
    setCloudLoginStatus('idle');
    setSelfhostLoginStatus('loading');
    await connectRemoteServer({ remoteServerUrl: url, storageMode: 'selfHost' });
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await signOut();
    } finally {
      setIsSigningOut(false);
    }
  };

  // Sync local UI status with real remote config
  useEffect(() => {
    if (isCloudAuthed) {
      setCloudLoginStatus('success');
      setSelfhostLoginStatus('idle');
      setPendingLoginMethod(null);
    } else if (isSelfHostAuthed) {
      setSelfhostLoginStatus('success');
      setCloudLoginStatus('idle');
      setPendingLoginMethod(null);
    }
  }, [isCloudAuthed, isSelfHostAuthed]);

  useEffect(() => {
    if (!isSelfHostAuthed || endpoint.trim()) return;
    setEndpoint(dataSyncConfig?.remoteServerUrl ?? '');
  }, [dataSyncConfig?.remoteServerUrl, endpoint, isSelfHostAuthed]);

  // If user changes self-host endpoint after success, require re-authorization.
  useEffect(() => {
    if (selfhostLoginStatus !== 'success') return;
    if (isSelfHostEndpointVerified) return;
    setSelfhostLoginStatus('idle');
  }, [isSelfHostEndpointVerified, selfhostLoginStatus]);

  // Surface requestAuthorization errors reported via store
  useEffect(() => {
    const message = remoteServerSyncError?.message;
    if (!message) return;
    setRemoteError(message);
    setPendingLoginMethod(null);
    if (cloudLoginStatus === 'loading') setCloudLoginStatus('error');
    if (selfhostLoginStatus === 'loading') setSelfhostLoginStatus('error');
  }, [remoteServerSyncError?.message, cloudLoginStatus, selfhostLoginStatus]);

  // Watch broadcasts from main process (polling result)
  useWatchBroadcast('authorizationSuccessful', async () => {
    setRemoteError(null);
    clearRemoteServerSyncError();
    setAuthProgress(null);
    if (pendingLoginMethod === 'cloud') {
      setCloudLoginStatus('success');
      setSelfhostLoginStatus('idle');
    } else if (pendingLoginMethod === 'selfhost') {
      setSelfhostLoginStatus('success');
      setCloudLoginStatus('idle');
    }
    setPendingLoginMethod(null);
    await refreshServerConfig();
  });

  useWatchBroadcast('authorizationFailed', ({ error }) => {
    setRemoteError(error);
    setAuthProgress(null);
    setPendingLoginMethod(null);
    if (cloudLoginStatus === 'loading') setCloudLoginStatus('error');
    if (selfhostLoginStatus === 'loading') setSelfhostLoginStatus('error');
  });

  useWatchBroadcast('authorizationProgress', (progress) => {
    setAuthProgress(progress);
    if (progress.phase === 'cancelled') {
      setCloudLoginStatus('idle');
      setSelfhostLoginStatus('idle');
      setPendingLoginMethod(null);
      setAuthProgress(null);
    }
  });

  // Sync local countdown from authProgress
  useEffect(() => {
    if (authProgress) {
      const seconds = Math.max(
        0,
        Math.ceil((authProgress.maxPollTime - authProgress.elapsed) / 1000),
      );
      setLocalRemainingSeconds(seconds);
    } else {
      setLocalRemainingSeconds(null);
    }
  }, [authProgress]);

  // Decrement local countdown every second for smooth UI updates
  useEffect(() => {
    if (localRemainingSeconds === null || localRemainingSeconds <= 0) return;

    const timer = setTimeout(() => {
      setLocalRemainingSeconds((prev) => {
        if (prev === null || prev <= 0) return prev;
        return prev - 1;
      });
    }, 1000);

    return () => clearTimeout(timer);
  }, [localRemainingSeconds]);

  const handleCancelAuth = async () => {
    setRemoteError(null);
    clearRemoteServerSyncError();

    setCloudLoginStatus('idle');
    setSelfhostLoginStatus('idle');
    setPendingLoginMethod(null);
    setAuthProgress(null);
    await remoteServerService.cancelAuthorization();
  };

  const renderSuccessContent = (method: LoginMethod) => {
    const isStatusMode = mode === 'status';
    const serverUrl = dataSyncConfig?.remoteServerUrl;

    const title = isStatusMode
      ? [method === 'cloud' ? t('screen5.status.cloud.title') : t('screen5.status.selfhost.title')]
      : [t('screen5.title'), t('screen5.title2'), t('screen5.title3')];

    const description = !isStatusMode
      ? t('screen5.description')
      : method === 'selfhost' && serverUrl
        ? t('screen5.status.selfhost.description', { url: serverUrl })
        : t('screen5.status.description');

    return (
      <Center gap={32} style={{ height: '100%', minHeight: '100%' }}>
        <Flexbox align={'flex-start'} justify={'flex-start'} style={{ width: '100%' }}>
          <LobeMessage sentences={title} />
          <Text as={'p'}>{description}</Text>
        </Flexbox>

        <Flexbox gap={16} style={{ width: '100%' }}>
          <UserInfo
            style={{
              background: cssVar.colorFillSecondary,
              borderRadius: 8,
            }}
          />
        </Flexbox>

        <Flexbox horizontal justify={'space-between'} style={{ marginTop: 32 }}>
          {isStatusMode ? (
            <Button
              disabled={isSigningOut}
              icon={LogOutIcon}
              style={{ color: cssVar.colorTextDescription }}
              variant={'ghost'}
              onClick={handleSignOut}
            >
              {isSigningOut ? t('screen5.actions.signingOut') : t('screen5.actions.signOut')}
            </Button>
          ) : (
            <Button
              icon={Undo2Icon}
              style={{ color: cssVar.colorTextDescription }}
              variant={'ghost'}
              onClick={onBack}
            >
              {t('back')}
            </Button>
          )}
          <Button variant={'primary'} onClick={onNext}>
            {isStatusMode ? t('screen5.actions.done') : t('next')}
          </Button>
        </Flexbox>
      </Center>
    );
  };

  // Render Cloud login content
  const renderCloudContent = () => {
    if (cloudLoginStatus === 'error') {
      const errorMessage = remoteError?.toLowerCase().includes('timed out')
        ? t('screen5.errors.timedOut')
        : remoteError || t('authResult.failed.desc');

      return (
        <Flexbox gap={16} style={{ width: '100%' }}>
          <Alert
            description={errorMessage}
            title={t('authResult.failed.title')}
            type={'secondary'}
          />
          <Button
            block
            icon={Cloud}
            size={'large'}
            variant={'primary'}
            onClick={() => setCloudLoginStatus('idle')}
          >
            {t('screen5.actions.tryAgain')}
          </Button>
        </Flexbox>
      );
    }

    if (cloudLoginStatus === 'loading') {
      const phaseText = t(authorizationPhaseI18nKeyMap[authProgress?.phase ?? 'browser_opened'], {
        defaultValue: t('screen5.actions.signingIn'),
      });

      return (
        <Flexbox gap={8} style={{ width: '100%' }}>
          <Button
            block
            disabled={true}
            icon={Cloud}
            loading={true}
            size={'large'}
            variant={'primary'}
          >
            {t('screen5.actions.signingIn')}
          </Button>
          <Text style={{ color: cssVar.colorTextDescription }} type={'secondary'}>
            {phaseText}
          </Text>
          <Flexbox horizontal align={'center'} justify={'space-between'}>
            {localRemainingSeconds !== null ? (
              <Text style={{ color: cssVar.colorTextDescription }} type={'secondary'}>
                {t('screen5.auth.remaining', {
                  time: localRemainingSeconds,
                })}
              </Text>
            ) : (
              <div />
            )}
            <Button size={'small'} variant={'ghost'} onClick={handleCancelAuth}>
              {t('screen5.actions.cancel')}
            </Button>
          </Flexbox>
        </Flexbox>
      );
    }

    return (
      <Button
        block
        disabled={isConnectingServer}
        icon={Cloud}
        loading={false}
        size={'large'}
        variant={'primary'}
        onClick={handleCloudLogin}
      >
        {t('screen5.actions.signInCloud')}
      </Button>
    );
  };

  // Render Self-host login content
  const renderSelfhostContent = () => {
    if (selfhostLoginStatus === 'error') {
      if (remoteError === AUTHORIZATION_LOCAL_NETWORK_DENIED)
        return <LocalNetworkDenied onRetry={() => setSelfhostLoginStatus('idle')} />;

      const errorMessage = remoteError?.toLowerCase().includes('timed out')
        ? t('screen5.errors.timedOut')
        : remoteError || t('authResult.failed.desc');

      return (
        <Flexbox gap={16} style={{ width: '100%' }}>
          <Alert
            description={errorMessage}
            title={t('authResult.failed.title')}
            type={'secondary'}
          />
          <Button icon={Server} variant={'primary'} onClick={() => setSelfhostLoginStatus('idle')}>
            {t('screen5.actions.tryAgain')}
          </Button>
        </Flexbox>
      );
    }

    if (selfhostLoginStatus === 'loading') {
      const phaseText = t(authorizationPhaseI18nKeyMap[authProgress?.phase ?? 'browser_opened'], {
        defaultValue: t('screen5.actions.connecting'),
      });

      return (
        <Flexbox gap={8} style={{ width: '100%' }}>
          <Button
            block
            disabled={true}
            icon={Server}
            loading={true}
            size={'large'}
            variant={'primary'}
          >
            {t('screen5.actions.connecting')}
          </Button>
          <Text style={{ color: cssVar.colorTextDescription }} type={'secondary'}>
            {phaseText}
          </Text>
          <Flexbox horizontal align={'center'} justify={'space-between'}>
            {localRemainingSeconds !== null ? (
              <Text style={{ color: cssVar.colorTextDescription }} type={'secondary'}>
                {t('screen5.auth.remaining', {
                  time: localRemainingSeconds,
                })}
              </Text>
            ) : (
              <div />
            )}
            <Button size={'small'} variant={'ghost'} onClick={handleCancelAuth}>
              {t('screen5.actions.cancel')}
            </Button>
          </Flexbox>
        </Flexbox>
      );
    }

    return (
      <Flexbox gap={16} style={{ width: '100%' }}>
        <Text color={cssVar.colorTextSecondary}>{t(loginMethodMetas.selfhost.descriptionKey)}</Text>
        <Input
          placeholder={t('screen5.selfhost.endpointPlaceholder')}
          prefix={<Icon icon={Server} style={{ marginRight: 4 }} />}
          size={'large'}
          style={{ width: '100%' }}
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          {...compositionProps}
          onContextMenu={async (e) => {
            if (!isDesktop) return;
            e.preventDefault();
            const { electronSystemService } = await import('@/services/electron/system');
            const input = e.target as HTMLInputElement;
            const selectionText = input.value.slice(
              input.selectionStart || 0,
              input.selectionEnd || 0,
            );
            await electronSystemService.showContextMenu('editor', {
              selectionText: selectionText || undefined,
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposingRef.current) {
              handleSelfhostConnect();
            }
          }}
        />
        <Button
          disabled={!endpoint.trim() || isConnectingServer}
          loading={false}
          size={'large'}
          style={{ width: '100%' }}
          variant={'primary'}
          onClick={handleSelfhostConnect}
        >
          {t('screen5.actions.connectToServer')}
        </Button>
      </Flexbox>
    );
  };

  if (successLoginMethod) return renderSuccessContent(successLoginMethod);

  return (
    <Center gap={32} style={{ height: '100%', minHeight: '100%' }}>
      <Flexbox align={'flex-start'} justify={'flex-start'} style={{ width: '100%' }}>
        <LobeMessage sentences={[t('screen5.title'), t('screen5.title2'), t('screen5.title3')]} />
        <Text as={'p'}>{t('screen5.description')}</Text>
      </Flexbox>

      <Flexbox align={'flex-start'} gap={16} style={{ width: '100%' }} width={'100%'}>
        {renderCloudContent()}
        <Flexbox horizontal justify={'center'} style={{ width: '100%' }}>
          {hasLegacyLocalDb && (
            <Button
              style={{ padding: 0 }}
              variant={'link'}
              onClick={() =>
                electronSystemService.openExternalLink(LEGACY_LOCAL_DB_MIGRATION_GUIDE_URL)
              }
            >
              {t('screen5.legacyLocalDb.link', 'Migrate legacy local database')}
            </Button>
          )}
        </Flexbox>
        {!showEndpoint ? (
          <Center width={'100%'}>
            <Button
              variant={'ghost'}
              style={{
                color: cssVar.colorTextSecondary,
              }}
              onClick={() => setShowEndpoint(true)}
            >
              {t(loginMethodMetas.selfhost.descriptionKey)}
            </Button>
          </Center>
        ) : (
          <>
            <Divider style={{ marginBlock: 16 }}>
              <Text fontSize={12} type={'secondary'}>
                OR
              </Text>
            </Divider>

            {/* Self-host option */}
            {renderSelfhostContent()}
          </>
        )}
      </Flexbox>
      {canStart() && (
        <Flexbox horizontal justify={'space-between'} style={{ marginTop: 32 }}>
          <Button
            icon={Undo2Icon}
            style={{ color: cssVar.colorTextDescription }}
            variant={'ghost'}
            onClick={onBack}
          >
            {t('back')}
          </Button>
          <Button variant={'primary'} onClick={onNext}>
            {t('next')}
          </Button>
        </Flexbox>
      )}
    </Center>
  );
});

LoginStep.displayName = 'LoginStep';

export default LoginStep;
