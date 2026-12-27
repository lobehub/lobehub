'use client';

import {
  Button,
  CopyButton,
  createModal,
  Flexbox,
  Icon,
  type ModalInstance,
  Spin,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleCheckIcon, ExternalLinkIcon } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';

import { useCodexSignIn } from './useCodexSignIn';

/** Where a ChatGPT account allows signing in with a code; it is off by default. */
const CHATGPT_SECURITY_URL = 'https://chatgpt.com/#settings/Security';

const styles = stylex.create({
  code: {
    display: 'flex',
    flex: '1',
    alignItems: 'center',
    justifyContent: 'center',
    paddingBlock: '16px',
    paddingInline: '24px',
    borderRadius: '12px',
    fontFamily: 'monospace',
    fontSize: '28px',
    fontWeight: 600,
    letterSpacing: '4px',
    backgroundColor: cssVar.colorFillTertiary,
  },
});

const Title = () => {
  const { t } = useTranslation('chat');
  return t('codexLogin.modal.title');
};

const Content = () => {
  const { t } = useTranslation('chat');
  const { close } = useModalContext();
  const { restart, state } = useCodexSignIn();

  if (state.step === 'done')
    return (
      <Flexbox gap={20}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Icon color={cssVar.colorSuccess} icon={CircleCheckIcon} />
          <Text>
            {state.account
              ? t('codexLogin.modal.doneAs', { account: state.account })
              : t('codexLogin.modal.done')}
          </Text>
        </Flexbox>
        <Button block variant={'primary'} onClick={close}>
          {t('codexLogin.modal.close')}
        </Button>
      </Flexbox>
    );

  if (state.step === 'error')
    return (
      <Flexbox gap={20}>
        <Text>{t(`codexLogin.modal.error.${state.reason}`)}</Text>
        <Button block variant={'primary'} onClick={() => void restart()}>
          {t('codexLogin.modal.retry')}
        </Button>
      </Flexbox>
    );

  return (
    <Flexbox gap={16}>
      <Text type={'secondary'}>{t('codexLogin.modal.desc')}</Text>
      <Flexbox horizontal align={'center'} gap={12}>
        <div {...stylex.props(styles.code)}>
          {state.step === 'code' ? state.userCode : <Spin size={'small'} />}
        </div>
        {state.step === 'code' && <CopyButton content={state.userCode} />}
      </Flexbox>
      <Button
        block
        disabled={state.step !== 'code'}
        icon={ExternalLinkIcon}
        variant={'primary'}
        onClick={() => {
          if (state.step === 'code') window.open(state.verificationUri, '_blank', 'noopener');
        }}
      >
        {t('codexLogin.modal.open')}
      </Button>
      <Flexbox horizontal align={'center'} gap={8} justify={'center'}>
        <Spin size={'small'} />
        <Text fontSize={13} type={'secondary'}>
          {t('codexLogin.modal.waiting')}
        </Text>
      </Flexbox>
      <Flexbox gap={4}>
        <Text fontSize={12} type={'secondary'}>
          <Trans
            i18nKey={'codexLogin.modal.enableHint'}
            ns={'chat'}
            components={{
              settings: <a href={CHATGPT_SECURITY_URL} rel={'noreferrer'} target={'_blank'} />,
            }}
          />
        </Text>
        <Text fontSize={12} type={'secondary'}>
          {t('codexLogin.modal.sharedHint')}
        </Text>
      </Flexbox>
    </Flexbox>
  );
};

/** Sign in to Codex once, for every cloud machine the person runs it on. */
export const openCodexSignInModal = (): ModalInstance =>
  createModal({
    content: <Content />,
    footer: null,
    maskClosable: false,
    title: <Title />,
    width: 'min(90vw, 440px)',
  });
