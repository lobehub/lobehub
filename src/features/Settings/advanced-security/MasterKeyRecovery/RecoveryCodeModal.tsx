'use client';

import {
  Alert,
  Block,
  Button,
  Checkbox,
  copyToClipboard,
  createModal,
  Flexbox,
  ModalFooter,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { exportTextFile } from '@/utils/exportTextFile';

import type { NewRecoveryCode, RecoveryFailure } from '../useMasterKeyRecovery';
import { recoveryFailureKey } from './failure';

const GROUPS_PER_LINE = 5;

const styles = stylex.create({
  body: { paddingBlock: 12, paddingInline: 16 },
  code: { letterSpacing: '0.04em', userSelect: 'all' },
});

const RecoveryCodeContent = ({ code, enable }: NewRecoveryCode) => {
  const { t } = useTranslation(['setting', 'common']);
  const { close } = useModalContext();
  const [kept, setKept] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [failure, setFailure] = useState<RecoveryFailure>();

  const groups = code.split('-');
  const lines = [groups.slice(0, GROUPS_PER_LINE), groups.slice(GROUPS_PER_LINE)];

  const copy = async () => {
    await copyToClipboard(code);
    toast.success(t('copySuccess', { ns: 'common' }));
  };
  const download = () =>
    exportTextFile({
      baseName: t('deviceSecurity.recovery.code.fileName'),
      content: `${t('deviceSecurity.recovery.code.fileIntro')}\n\n${code}\n`,
      extension: 'txt',
      filterName: 'TXT',
      mimeType: 'text/plain',
    });

  const confirm = async () => {
    setEnabling(true);
    setFailure(undefined);
    const failed = await enable();
    setEnabling(false);
    if (failed) return setFailure(failed);
    toast.success(t('deviceSecurity.recovery.code.enabled'));
    close();
  };

  return (
    <>
      <Flexbox gap={16} {...stylex.props(styles.body)}>
        <Text type={'secondary'}>{t('deviceSecurity.recovery.code.once')}</Text>
        <Block padding={16} variant={'filled'}>
          <Flexbox align={'center'} gap={4} {...stylex.props(styles.code)}>
            {lines.map((line) => (
              <Text code fontSize={14} key={line.join('-')}>
                {line.join('-')}
              </Text>
            ))}
          </Flexbox>
        </Block>
        <Flexbox horizontal gap={8}>
          <Button onClick={copy}>{t('copy', { ns: 'common' })}</Button>
          <Button onClick={download}>{t('deviceSecurity.recovery.code.download')}</Button>
        </Flexbox>
        <Checkbox checked={kept} onChange={setKept}>
          {t('deviceSecurity.recovery.code.kept')}
        </Checkbox>
        {failure && (
          <Alert
            showIcon
            title={t(recoveryFailureKey(failure, 'code'))}
            type={'error'}
            variant={'filled'}
          />
        )}
      </Flexbox>
      <ModalFooter>
        <Button disabled={enabling} onClick={close}>
          {t('cancel', { ns: 'common' })}
        </Button>
        <Button disabled={!kept} loading={enabling} type={'primary'} onClick={confirm}>
          {t('deviceSecurity.recovery.code.enable')}
        </Button>
      </ModalFooter>
    </>
  );
};

/** Shows a new recovery code, the only time it is there. It works once the person has kept it. */
export const openRecoveryCodeModal = (code: NewRecoveryCode) =>
  createModal({
    content: <RecoveryCodeContent {...code} />,
    // A click next to it would throw the code away.
    maskClosable: false,
    styles: { content: { padding: 0 } },
    title: t('deviceSecurity.recovery.code.newTitle', { ns: 'setting' }),
    width: 'min(90vw, 480px)',
  });
