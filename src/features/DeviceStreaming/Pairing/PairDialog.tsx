'use client';

import { ICON_DISPLAY_SIZE } from '@lobechat/const/iconSize';
import type { StreamPairingState } from '@lobechat/electron-client-ipc';
import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { Button, createModal, Flexbox, Icon, Text, useModalContext } from '@lobehub/ui';
import { t as translate } from 'i18next';
import { CheckIcon, Loader2Icon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

/** `host`: this computer invites the other; `viewer`: this device pairs with the other. */
export type PairMode = 'host' | 'viewer';

const FAILURES = {
  cancelled: 'streaming.pair.failed.cancelled',
  denied: 'streaming.pair.failed.denied',
  identity_changed: 'streaming.pair.failed.identityChanged',
  no_answer: 'streaming.pair.failed.noAnswer',
  pair_unsupported: 'streaming.pair.failed.outdated',
  target_offline: 'streaming.pair.failed.offline',
  viewing: 'streaming.pair.failed.viewing',
} as const;

const failureKey = (reason: string | undefined) =>
  FAILURES[(reason ?? '') as keyof typeof FAILURES] ?? 'streaming.pair.failed.other';

const grouped = (code: string) =>
  code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;

const Digits = ({ code }: { code: string }) => (
  <Text
    aria-label={code}
    style={{
      fontFamily: 'var(--lobe-font-family-code, ui-monospace, monospace)',
      fontSize: 40,
      fontVariantNumeric: 'tabular-nums',
      fontWeight: 500,
      letterSpacing: '0.06em',
      lineHeight: 1,
    }}
  >
    {grouped(code)}
  </Text>
);

const Outcome = ({ ok, title, body }: { body: string; ok: boolean; title: string }) => (
  <Flexbox align={'center'} gap={8} style={{ paddingBlock: 8, textAlign: 'center' }}>
    <Icon icon={ok ? CheckIcon : XIcon} size={ICON_DISPLAY_SIZE.xs} />
    <Text strong>{title}</Text>
    <Text type={'secondary'}>{body}</Text>
  </Flexbox>
);

const PairAttempt = ({
  deviceId,
  mode,
  name,
  onRetry,
}: {
  deviceId: string;
  mode: PairMode;
  name: string;
  onRetry: () => void;
}) => {
  const { t } = useTranslation('device');
  const { close } = useModalContext();
  const [state, setState] = useState<Partial<StreamPairingState>>({
    stage: mode === 'host' ? 'waiting' : 'connecting',
  });
  const session = useRef<string | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const start =
      mode === 'host'
        ? electronStreamingService.invitePairing
        : electronStreamingService.pairDevice;
    start
      .call(electronStreamingService, deviceId)
      .then(({ sessionId }) => {
        if (live) session.current = sessionId;
        else void electronStreamingService.cancelPairing(sessionId);
      })
      .catch(() => live && setState({ reason: 'failed', stage: 'failed' }));
    return () => {
      live = false;
      const sessionId = session.current;
      // Closed while it was still going: nothing is kept on either side.
      if (sessionId) void electronStreamingService.cancelPairing(sessionId);
    };
  }, [deviceId, mode]);

  useWatchBroadcast('streamPairingChanged', (next) => {
    if (next.sessionId !== session.current || next.role !== mode) return;
    setState(next);
    if (next.stage === 'paired' || next.stage === 'failed') session.current = undefined;
  });

  const answer = (choice: 'allow' | 'deny') => {
    if (state.requestId !== undefined)
      void electronStreamingService.answerPairing(state.requestId, choice);
  };

  const body = (() => {
    switch (state.stage) {
      case 'paired': {
        return (
          <Outcome
            ok
            title={t('streaming.pair.paired.title', { name })}
            body={
              mode === 'host'
                ? t('streaming.pair.paired.host', { name })
                : t('streaming.pair.paired.viewer', { name })
            }
          />
        );
      }
      case 'failed': {
        return (
          <Outcome
            body={t(failureKey(state.reason), { name })}
            ok={false}
            title={t('streaming.pair.failed.title')}
          />
        );
      }
      case 'confirm':
      case 'code': {
        return (
          <Flexbox align={'center'} gap={10} style={{ paddingBlock: 12 }}>
            <Digits code={state.code ?? ''} />
            <Text type={'secondary'}>
              {state.stage === 'confirm'
                ? t('streaming.pair.confirmQuestion', { name })
                : t('streaming.pair.waitingConfirm', { name })}
            </Text>
          </Flexbox>
        );
      }
      default: {
        return (
          <Flexbox horizontal align={'center'} gap={8} style={{ paddingBlock: 12 }}>
            <Icon spin icon={Loader2Icon} />
            <Text type={'secondary'}>
              {mode === 'host'
                ? t('streaming.pair.waitingDevice', { name })
                : t('streaming.pair.connecting', { name })}
            </Text>
          </Flexbox>
        );
      }
    }
  })();

  const done = state.stage === 'paired' || state.stage === 'failed';
  return (
    <Flexbox gap={12}>
      {!done && (
        <Text type={'secondary'}>
          {mode === 'host'
            ? t('streaming.pair.intro.host', { name })
            : t('streaming.pair.intro.viewer', { name })}
        </Text>
      )}
      {body}
      {state.stage === 'confirm' && (
        <Text type={'secondary'}>{t('streaming.pair.confirmNote', { name })}</Text>
      )}
      <Flexbox horizontal gap={8} justify={'flex-end'} style={{ marginTop: 4 }}>
        {state.stage === 'confirm' ? (
          <>
            <Button onClick={() => answer('deny')}>{t('streaming.pair.cancel')}</Button>
            <Button type={'primary'} onClick={() => answer('allow')}>
              {t('streaming.pair.match')}
            </Button>
          </>
        ) : done ? (
          <>
            {state.stage === 'failed' && state.reason !== 'cancelled' && (
              <Button onClick={onRetry}>{t('streaming.pair.retry')}</Button>
            )}
            <Button type={'primary'} onClick={() => close()}>
              {t('streaming.pair.done')}
            </Button>
          </>
        ) : (
          <Button onClick={() => close()}>{t('streaming.pair.cancel')}</Button>
        )}
      </Flexbox>
    </Flexbox>
  );
};

export const PairDialogContent = (props: { deviceId: string; mode: PairMode; name: string }) => {
  const [attempt, setAttempt] = useState(0);
  // A new attempt starts from scratch: a new session, the first stage again.
  return <PairAttempt {...props} key={attempt} onRetry={() => setAttempt((n) => n + 1)} />;
};

/**
 * Pairs this device with `deviceId` for unattended access: `host` invites it to view this computer
 * later (the person here compares the digits and allows), `viewer` asks to view it later (the person
 * there does). Closing before it is done cancels it.
 */
export const showPairDialog = (options: { deviceId: string; mode: PairMode; name: string }) =>
  createModal({
    content: <PairDialogContent {...options} />,
    footer: null,
    maskClosable: false,
    title: translate('streaming.pair.title', { name: options.name, ns: 'device' }),
    width: 420,
  });
