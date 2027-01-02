'use client';

import type { PasskeyRequestInfo } from '@lobechat/electron-client-ipc';
import {
  Alert,
  Block,
  Button,
  createModal,
  Flexbox,
  ModalFooter,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { deviceKeyService, type PasskeyPurpose } from '@/services/deviceKey';
import { electronSystemService } from '@/services/electron/system';

import type { RecoveryFailure } from '../useMasterKeyRecovery';
import { recoveryFailureKey } from './failure';

const POLL_INTERVAL = 1500;

const styles = stylex.create({
  body: { paddingBlock: 12, paddingInline: 16 },
  code: { letterSpacing: '0.2em' },
});

const openPage = (url: string) => void electronSystemService.openExternalLink(url);

/** What the page in the browser answered, or nothing once the request is gone. */
const waitForAnswer = async (requestId: string, stopped: () => boolean) => {
  while (!stopped()) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL));
    try {
      const request = await deviceKeyService.getPasskeyRequest(requestId);
      if (!request) return;
      if (request.answer) return request.answer;
    } catch (error) {
      // The network may be back before the request is gone.
      console.error('[PasskeyModal]', error);
    }
  }
};

interface PasskeyModalProps {
  onAnswer: (requestId: string, answer: string) => Promise<RecoveryFailure | undefined>;
  purpose: PasskeyPurpose;
  request: PasskeyRequestInfo;
  /** The page that answers. */
  url: string;
}

const PasskeyContent = ({ onAnswer, purpose, request, url }: PasskeyModalProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const { close } = useModalContext();
  const [failure, setFailure] = useState<'expired' | RecoveryFailure>();
  const [answered, setAnswered] = useState(false);

  // Once for each request, and the modal is only ever for one.
  useEffect(() => {
    let closed = false;
    const settle = async () => {
      const answer = await waitForAnswer(request.id, () => closed);
      if (closed) return;
      if (!answer) return setFailure('expired');
      setAnswered(true);
      const failed = await onAnswer(request.id, answer);
      if (failed) return setFailure(failed);
      toast.success(
        t(
          purpose === 'add'
            ? 'deviceSecurity.recovery.passkey.added'
            : 'deviceSecurity.recovery.done',
        ),
      );
      close();
    };
    void settle();
    return () => {
      closed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.id]);

  return (
    <>
      <Flexbox gap={16} {...stylex.props(styles.body)}>
        {failure ? (
          <Alert
            showIcon
            type={'error'}
            variant={'filled'}
            title={t(
              failure === 'expired'
                ? 'deviceSecurity.recovery.passkey.expired'
                : recoveryFailureKey(failure, 'passkey'),
            )}
          />
        ) : (
          <>
            <Text type={'secondary'}>{t('deviceSecurity.recovery.passkey.continueDesc')}</Text>
            <Block padding={16} variant={'filled'}>
              <Flexbox align={'center'} gap={4}>
                <Text fontSize={12} type={'secondary'}>
                  {t('deviceSecurity.recovery.passkey.confirmCode')}
                </Text>
                <Text fontSize={24} weight={600} {...stylex.props(styles.code)}>
                  {request.confirmCode}
                </Text>
              </Flexbox>
            </Block>
          </>
        )}
      </Flexbox>
      <ModalFooter>
        <Button onClick={close}>{t(failure ? 'close' : 'cancel', { ns: 'common' })}</Button>
        {!failure && (
          <Button loading={answered} onClick={() => openPage(url)}>
            {t('deviceSecurity.recovery.passkey.openAgain')}
          </Button>
        )}
      </ModalFooter>
    </>
  );
};

/** Opens the page in the browser that asks for a passkey, and waits for its answer. */
export const openPasskeyModal = (props: PasskeyModalProps) => {
  openPage(props.url);
  createModal({
    content: <PasskeyContent {...props} />,
    maskClosable: false,
    styles: { content: { padding: 0 } },
    title: t('deviceSecurity.recovery.passkey.continueTitle', { ns: 'setting' }),
    width: 'min(90vw, 420px)',
  });
};
