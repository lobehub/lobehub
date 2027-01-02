'use client';

import { securityCode } from '@lobechat/device-key';
import { Alert, Button, confirmModal, Skeleton, Tag } from '@lobehub/ui';
import { Form, type FormFieldProps, useForm } from '@lobehub/ui/form';
import { useTranslation } from 'react-i18next';

import { FORM_STYLE } from '@/const/layoutTokens';

import type { MasterKeyFailure, useMasterKey } from './useMasterKey';
import { useRegisteredDevices } from './useRegisteredDevices';

export const MASTER_KEY_FAILURE_KEYS = {
  'app-unsupported': 'deviceSecurity.failure.appUnsupported',
  'failed': 'deviceSecurity.failure.failed',
  'locked': 'deviceSecurity.failure.locked',
  'save': 'deviceSecurity.masterKey.saveFailed',
} as const satisfies Record<MasterKeyFailure, string>;

interface MasterKeyProps {
  masterKey: ReturnType<typeof useMasterKey>;
  /** Registers this computer again, which also tells the account its encryption key. */
  onRequest: () => Promise<void>;
  publicKey: string;
  requesting: boolean;
}

/** The account's master key on this computer: make it, wait for it, or start over. */
const MasterKey = ({ masterKey, onRequest, publicKey, requesting }: MasterKeyProps) => {
  const { t } = useTranslation('setting');
  const form = useForm();
  const { data: devices } = useRegisteredDevices();
  const {
    checkFailure,
    checking,
    create,
    failure,
    onDevices,
    pending,
    recoverable,
    refresh,
    reset,
    sealedBy,
    state,
  } = masterKey;

  const confirmReset = () =>
    confirmModal({
      content: t('deviceSecurity.masterKey.reset.confirm'),
      okButtonProps: { danger: true },
      okText: t('deviceSecurity.masterKey.reset.action'),
      onOk: reset,
      title: t('deviceSecurity.masterKey.reset.confirmTitle'),
    });

  const retry = (
    <Button loading={checking} onClick={() => refresh()}>
      {t('deviceSecurity.problem.retry')}
    </Button>
  );

  const readyDesc = () => {
    if (!sealedBy || sealedBy === publicKey) return t('deviceSecurity.masterKey.readyDesc');
    return t('deviceSecurity.masterKey.sharedDesc', {
      // Made here from the key that signed, so a made-up device shows.
      code: securityCode(sealedBy),
      name:
        devices?.find((device) => device.publicKey === sealedBy)?.name ||
        t('deviceSecurity.devices.unnamed'),
    });
  };

  const field = (): Pick<FormFieldProps, 'children' | 'desc' | 'label'> => {
    const label = t('deviceSecurity.masterKey.status');
    switch (state) {
      case 'loading': {
        return { children: <Skeleton height={22} width={64} />, label };
      }
      case 'load-failed': {
        return { children: retry, desc: t('deviceSecurity.masterKey.loadFailed'), label };
      }
      case 'none': {
        return {
          children: (
            <Button loading={pending} type={'primary'} onClick={create}>
              {t('deviceSecurity.masterKey.create.action')}
            </Button>
          ),
          desc: t('deviceSecurity.masterKey.create.desc'),
          label: t('deviceSecurity.masterKey.create.title'),
        };
      }
      case 'waiting': {
        // No device is left that could give it to this one.
        if (!onDevices)
          return {
            children: <Tag color={'warning'}>{t('deviceSecurity.recovery.needed')}</Tag>,
            desc: t('deviceSecurity.recovery.neededDesc'),
            label,
          };
        // Registered by an app from before the master key.
        if (!devices?.find((device) => device.publicKey === publicKey)?.encryptionKey)
          return {
            children: (
              <Button loading={requesting} type={'primary'} onClick={onRequest}>
                {t('deviceSecurity.masterKey.request.action')}
              </Button>
            ),
            desc: t('deviceSecurity.masterKey.request.desc'),
            label,
          };
        return {
          children: <Tag color={'warning'}>{t('deviceSecurity.masterKey.waiting')}</Tag>,
          desc: t(
            recoverable
              ? 'deviceSecurity.masterKey.waitingOrRecoverDesc'
              : 'deviceSecurity.masterKey.waitingDesc',
          ),
          label,
        };
      }
      case 'broken': {
        return {
          children: retry,
          desc:
            checkFailure === 'locked' || checkFailure === 'app-unsupported'
              ? t(MASTER_KEY_FAILURE_KEYS[checkFailure])
              : t('deviceSecurity.masterKey.broken'),
          label,
        };
      }
      case 'ready': {
        return {
          children: <Tag color={'success'}>{t('deviceSecurity.masterKey.ready')}</Tag>,
          desc: readyDesc(),
          label,
        };
      }
    }
  };

  const fields: FormFieldProps[] = [{ ...field(), minWidth: undefined }];
  if (state === 'ready' || state === 'waiting' || state === 'broken')
    fields.push({
      children: (
        <Button danger loading={pending} onClick={confirmReset}>
          {t('deviceSecurity.masterKey.reset.action')}
        </Button>
      ),
      desc: t('deviceSecurity.masterKey.reset.desc'),
      label: t('deviceSecurity.masterKey.reset.title'),
      minWidth: undefined,
    });

  return (
    <>
      {failure && (
        <Alert
          showIcon
          title={t(MASTER_KEY_FAILURE_KEYS[failure])}
          type={'error'}
          variant={'filled'}
        />
      )}
      <Form
        collapsible={false}
        form={form}
        items={[{ children: fields, title: t('deviceSecurity.masterKey.title') }]}
        itemsType={'group'}
        variant={'filled'}
        {...FORM_STYLE}
      />
    </>
  );
};

export default MasterKey;
