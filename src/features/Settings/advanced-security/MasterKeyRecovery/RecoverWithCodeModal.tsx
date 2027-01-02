'use client';

import { parseRecoveryCode } from '@lobechat/device-key';
import {
  Alert,
  Button,
  createModal,
  Flexbox,
  ModalFooter,
  Text,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { RecoveryFailure } from '../useMasterKeyRecovery';
import { recoveryFailureKey } from './failure';

const styles = stylex.create({
  body: { paddingBlock: 12, paddingInline: 16 },
});

interface RecoverWithCodeProps {
  onRecover: (code: string) => Promise<RecoveryFailure | undefined>;
}

const RecoverWithCode = ({ onRecover }: RecoverWithCodeProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const { close } = useModalContext();
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();

  const recover = async () => {
    // A missing or wrong character shows at once, without asking the server.
    if (!parseRecoveryCode(code)) return setProblem(t('deviceSecurity.recovery.code.incomplete'));
    setPending(true);
    setProblem(undefined);
    const failure = await onRecover(code);
    setPending(false);
    if (failure) return setProblem(t(recoveryFailureKey(failure, 'code')));
    toast.success(t('deviceSecurity.recovery.done'));
    close();
  };

  return (
    <>
      <Flexbox gap={16} {...stylex.props(styles.body)}>
        <Text type={'secondary'}>{t('deviceSecurity.recovery.code.enterDesc')}</Text>
        <TextArea
          autoFocus
          aria-label={t('deviceSecurity.recovery.code.title')}
          autoComplete={'off'}
          placeholder={'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX'}
          rows={3}
          spellCheck={false}
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setProblem(undefined);
          }}
        />
        {problem && <Alert showIcon title={problem} type={'error'} variant={'filled'} />}
      </Flexbox>
      <ModalFooter>
        <Button disabled={pending} onClick={close}>
          {t('cancel', { ns: 'common' })}
        </Button>
        <Button disabled={!code.trim()} loading={pending} type={'primary'} onClick={recover}>
          {t('deviceSecurity.recovery.recover')}
        </Button>
      </ModalFooter>
    </>
  );
};

export const openRecoverWithCodeModal = (props: RecoverWithCodeProps) =>
  createModal({
    content: <RecoverWithCode {...props} />,
    maskClosable: false,
    styles: { content: { padding: 0 } },
    title: t('deviceSecurity.recovery.code.enterTitle', { ns: 'setting' }),
    width: 'min(90vw, 480px)',
  });
