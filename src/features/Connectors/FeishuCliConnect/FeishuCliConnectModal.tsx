'use client';

import { Button, CopyButton, Flexbox, Icon, Modal, QRCode, Spin, Steps, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ExternalLinkIcon, RefreshCwIcon } from 'lucide-react';
import { memo, useEffect, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import QrCodeSketch from '@/components/Skeleton/Sketch/QrCode';
import { ICON_SIZE } from '@/const/iconSize';
import {
  registrationPollInterval,
  tolerateTransientPollFailure,
} from '@/features/AgentChannel/quickSetup/links';
import { useClientDataSWR } from '@/libs/swr';
import { feishuCliConnectorService } from '@/services/feishuCliConnector';

import {
  createFeishuCliFlowState,
  feishuCliFlowReducer,
  type FeishuCliPollResult,
  type FeishuCliStep,
  getFeishuCliFailure,
} from './flow';

const QR_SIZE = 168;

const styles = stylex.create({
  qrSlot: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: QR_SIZE + 16,
    height: QR_SIZE + 16,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    // The code is scanned off a white card in either theme.
    backgroundColor: '#fff',
  },
});

interface FlowProps {
  initialStep: FeishuCliStep;
  onConnected: () => void;
}

/**
 * The two scans in one place: create the LobeHub app in the user's Feishu,
 * then authorize it. Each step polls while its code is shown; an expired,
 * declined or failed code offers a new one, and authorizing can start over
 * with a new app when the old one is gone.
 */
const FeishuCliConnectFlow = memo<FlowProps>(({ initialStep, onConnected }) => {
  const { t } = useTranslation('tool');
  const [state, dispatch] = useReducer(feishuCliFlowReducer, initialStep, createFeishuCliFlowState);
  const { attempt, brand, done, slowDowns, step } = state;
  const pollFailuresRef = useRef(0);
  // Each opening starts fresh codes: a cached session from an earlier opening
  // may be expired or already used.
  const [opening] = useState(() => Math.random().toString(36).slice(2));

  const {
    data: session,
    error: beginError,
    isLoading: beginning,
  } = useClientDataSWR(
    ['connector/feishuCliBegin', opening, step, attempt],
    () =>
      step === 'app' ? feishuCliConnectorService.appBegin() : feishuCliConnectorService.userBegin(),
    {
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
    },
  );

  const { data: poll, error: pollError } = useClientDataSWR(
    session && !done ? ['connector/feishuCliPoll', opening, step, session.deviceCode, brand] : null,
    () =>
      tolerateTransientPollFailure<FeishuCliPollResult, FeishuCliPollResult>(
        async () =>
          (step === 'app'
            ? await feishuCliConnectorService.appPoll({ brand, deviceCode: session!.deviceCode })
            : await feishuCliConnectorService.userPoll({
                deviceCode: session!.deviceCode,
              })) as FeishuCliPollResult,
        pollFailuresRef,
        { status: 'pending' },
      ),
    {
      onSuccess: (result: FeishuCliPollResult) => dispatch({ result, step, type: 'polled' }),
      refreshInterval: (result?: FeishuCliPollResult) =>
        !result || result.status === 'pending'
          ? registrationPollInterval(session?.interval, slowDowns)
          : 0,
      revalidateOnFocus: false,
      shouldRetryOnError: false,
    },
  );

  useEffect(() => {
    if (done) onConnected();
    // Once, when the flow finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  const restart = (type: 'regenerate' | 'startOver') => {
    pollFailuresRef.current = 0;
    dispatch({ type });
  };

  const failure = getFeishuCliFailure({
    beginFailed: !!beginError,
    poll,
    pollFailed: !!pollError,
  });
  // Authorizing may also show a code to confirm on the Feishu side.
  const userCode =
    step === 'user' ? (session as { userCode?: string } | undefined)?.userCode : undefined;

  return (
    <Flexbox data-testid={'feishu-cli-connect'} gap={24}>
      <Steps
        current={step === 'app' ? 0 : 1}
        items={[
          { title: t('connector.feishuCli.steps.app') },
          { title: t('connector.feishuCli.steps.user') },
        ]}
      />
      <Flexbox horizontal align={'center'} gap={20} wrap={'wrap'}>
        <div {...stylex.props(styles.qrSlot)}>
          {beginning || !session ? (
            failure ? null : (
              <QrCodeSketch whiteCard size={QR_SIZE} />
            )
          ) : (
            <QRCode
              bgColor={'#fff'}
              bordered={false}
              color={'#000'}
              size={QR_SIZE}
              value={session.url}
            />
          )}
        </div>

        <Flexbox flex={1} gap={10} style={{ minWidth: 200 }}>
          <Text weight={600}>{t(`connector.feishuCli.${step}.title`)}</Text>
          <Text fontSize={13} type={'secondary'}>
            {t(`connector.feishuCli.${step}.desc`)}
          </Text>

          {failure ? (
            <Flexbox gap={8}>
              <Text fontSize={13} type={'danger'}>
                {t(`connector.feishuCli.failure.${failure}`)}
              </Text>
              <Flexbox horizontal gap={8} wrap={'wrap'}>
                <Button icon={<Icon icon={RefreshCwIcon} />} onClick={() => restart('regenerate')}>
                  {t('connector.feishuCli.regenerate')}
                </Button>
                {step === 'user' && (
                  <Button variant={'text'} onClick={() => restart('startOver')}>
                    {t('connector.feishuCli.startOver')}
                  </Button>
                )}
              </Flexbox>
            </Flexbox>
          ) : (
            session && (
              <Flexbox gap={6}>
                {userCode && (
                  <Flexbox horizontal align={'center'} gap={6}>
                    <Text fontSize={13} type={'secondary'}>
                      {t('connector.feishuCli.userCode')}
                    </Text>
                    <Text code fontSize={13}>
                      {userCode}
                    </Text>
                    <CopyButton content={userCode} size={'small'} />
                  </Flexbox>
                )}
                <Flexbox horizontal align={'center'} gap={8}>
                  <Spin size={'small'} />
                  <Text fontSize={13} type={'secondary'}>
                    {t('connector.feishuCli.waiting')}
                  </Text>
                </Flexbox>
                <a href={session.url} rel={'noreferrer'} target={'_blank'}>
                  <Flexbox horizontal align={'center'} gap={4}>
                    <Text fontSize={13}>{t('connector.feishuCli.openLink')}</Text>
                    <Icon icon={ExternalLinkIcon} size={ICON_SIZE.xs} />
                  </Flexbox>
                </a>
              </Flexbox>
            )
          )}
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

FeishuCliConnectFlow.displayName = 'FeishuCliConnectFlow';

interface FeishuCliConnectModalProps extends FlowProps {
  onClose: () => void;
  open: boolean;
}

/** Closing the dialog abandons the codes: nothing polls them once it is gone. */
const FeishuCliConnectModal = memo<FeishuCliConnectModalProps>(
  ({ initialStep, onClose, onConnected, open }) => {
    const { t } = useTranslation('tool');
    return (
      <Modal
        centered
        destroyOnHidden
        footer={null}
        open={open}
        title={t('connector.feishuCli.title')}
        width={560}
        onCancel={onClose}
      >
        {open && <FeishuCliConnectFlow initialStep={initialStep} onConnected={onConnected} />}
      </Modal>
    );
  },
);

FeishuCliConnectModal.displayName = 'FeishuCliConnectModal';

export default FeishuCliConnectModal;
