'use client';

import { isQuantumResistant } from '@lobechat/device-key';
import type { DeviceKeyDegradedReason, DeviceKeyProblem } from '@lobechat/electron-client-ipc';
import { Alert, Button, confirmModal, CopyButton, Flexbox, Skeleton, Tag, Text } from '@lobehub/ui';
import { Form, type FormFieldProps, useForm } from '@lobehub/ui/form';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { AdvancedSecurityFormSkeleton } from '@/components/Skeleton/Settings/tabs/AdvancedSecurity';
import { FORM_STYLE } from '@/const/layoutTokens';

import LevelTag from './LevelTag';
import MasterKey from './MasterKey';
import MasterKeyRecovery from './MasterKeyRecovery';
import QuantumResistantTag from './QuantumResistantTag';
import RegisteredDevices from './RegisteredDevices';
import { type ActionFailure, useDeviceSecurity } from './useDeviceSecurity';
import { useMasterKey } from './useMasterKey';

const DEGRADED_KEYS = {
  'app-not-signed': 'deviceSecurity.degraded.appNotSigned',
  'hardware-unavailable': 'deviceSecurity.degraded.hardwareUnavailable',
  'linux': 'deviceSecurity.degraded.linux',
  'no-keyring': 'deviceSecurity.degraded.noKeyring',
} as const satisfies Record<DeviceKeyDegradedReason, string>;

const PROBLEM_KEYS = {
  'app-unsupported': 'deviceSecurity.problem.appUnsupported',
  'key-error': 'deviceSecurity.problem.keyError',
  'key-missing': 'deviceSecurity.problem.keyMissing',
  'record-invalid': 'deviceSecurity.problem.recordInvalid',
} as const satisfies Record<DeviceKeyProblem, string>;

const FAILURE_KEYS = {
  'app-unsupported': 'deviceSecurity.failure.appUnsupported',
  'failed': 'deviceSecurity.failure.failed',
  'locked': 'deviceSecurity.failure.locked',
  'register': 'deviceSecurity.failure.register',
  'unregister': 'deviceSecurity.failure.unregister',
} as const satisfies Record<ActionFailure, string>;

/** This computer's key: add it, see its code and how well it is kept, or remove it. */
const DeviceSecurity = () => {
  const { t } = useTranslation('setting');
  const form = useForm();
  const {
    checking,
    enroll,
    error,
    failure,
    pending,
    refresh,
    register,
    registered,
    registration,
    remove,
    status,
  } = useDeviceSecurity();
  const masterKey = useMasterKey(status?.state === 'enrolled' ? status.publicKey : undefined);

  if (!status) {
    if (error)
      return (
        <AsyncError error={error} retrying={checking} variant={'block'} onRetry={() => refresh()} />
      );
    return <AdvancedSecurityFormSkeleton />;
  }

  const confirmRemove = () =>
    confirmModal({
      content: (
        <Flexbox gap={12}>
          <Text>{t('deviceSecurity.remove.confirm')}</Text>
          {masterKey.solelyHere && (
            <Text>
              {t(
                masterKey.recoverable
                  ? 'deviceSecurity.remove.confirmRecoverable'
                  : 'deviceSecurity.remove.confirmMasterKey',
              )}
            </Text>
          )}
        </Flexbox>
      ),
      okButtonProps: { danger: true },
      okText: t('deviceSecurity.remove.action'),
      onOk: remove,
      title: t('deviceSecurity.remove.confirmTitle'),
    });

  const codeField = (code: string): FormFieldProps => ({
    children: (
      <Flexbox horizontal align={'center'} gap={4}>
        <Text code fontSize={14}>
          {code}
        </Text>
        <CopyButton content={code} size={'small'} />
      </Flexbox>
    ),
    desc: t('deviceSecurity.code.desc'),
    label: t('deviceSecurity.code.title'),
    minWidth: undefined,
  });

  const accountField = (): FormFieldProps => {
    const label = t('deviceSecurity.account.title');
    if (registered)
      return {
        children: <Tag color={'success'}>{t('deviceSecurity.account.registered')}</Tag>,
        desc: t('deviceSecurity.account.desc'),
        label,
        minWidth: undefined,
      };
    if (registered === false)
      return {
        children: (
          <Button loading={pending} type={'primary'} onClick={register}>
            {t('deviceSecurity.account.action')}
          </Button>
        ),
        desc: t('deviceSecurity.account.missing'),
        label,
        minWidth: undefined,
      };
    if (registration.error)
      return {
        children: (
          <Button loading={registration.checking} onClick={() => registration.refresh()}>
            {t('deviceSecurity.problem.retry')}
          </Button>
        ),
        desc: t('deviceSecurity.account.failed'),
        label,
        minWidth: undefined,
      };
    return { children: <Skeleton height={22} width={64} />, label, minWidth: undefined };
  };

  const removeField: FormFieldProps = {
    children: (
      <Button danger loading={pending} onClick={confirmRemove}>
        {t('deviceSecurity.remove.action')}
      </Button>
    ),
    desc: t('deviceSecurity.remove.desc'),
    label: t('deviceSecurity.remove.title'),
    minWidth: undefined,
  };

  const fields: FormFieldProps[] = [];
  if (status.state === 'not-enrolled') {
    fields.push({
      children: (
        <Button loading={pending} type={'primary'} onClick={enroll}>
          {t('deviceSecurity.join.action')}
        </Button>
      ),
      desc: t('deviceSecurity.join.desc'),
      label: t('deviceSecurity.join.title'),
      minWidth: undefined,
    });
  } else if (status.state === 'enrolled') {
    fields.push(
      codeField(status.securityCode),
      {
        children: (
          <Flexbox horizontal align={'center'} gap={8}>
            <LevelTag level={status.level} />
            {isQuantumResistant(status.publicKey) && <QuantumResistantTag />}
          </Flexbox>
        ),
        desc: status.degradedReason
          ? t(DEGRADED_KEYS[status.degradedReason])
          : t('deviceSecurity.level.hardwareDesc'),
        label: t('deviceSecurity.level.title'),
        minWidth: undefined,
      },
      accountField(),
      removeField,
    );
  } else {
    if (status.securityCode) fields.push(codeField(status.securityCode));
    // Another build or app still uses this key, so this one does not offer to delete it.
    if (status.problem !== 'app-unsupported') fields.push(removeField);
  }

  return (
    <>
      {status.state === 'unavailable' && (
        <Alert
          showIcon
          description={t(PROBLEM_KEYS[status.problem])}
          title={t('deviceSecurity.problem.title')}
          type={'error'}
          variant={'filled'}
          action={
            <Button loading={checking} size={'small'} onClick={() => refresh()}>
              {t('deviceSecurity.problem.retry')}
            </Button>
          }
        />
      )}
      {failure && (
        <Alert showIcon title={t(FAILURE_KEYS[failure])} type={'error'} variant={'filled'} />
      )}
      <Form
        collapsible={false}
        form={form}
        items={[{ children: fields, title: t('deviceSecurity.title') }]}
        itemsType={'group'}
        variant={'filled'}
        {...FORM_STYLE}
      />
      {status.state === 'enrolled' && registered && (
        <>
          <MasterKey
            masterKey={masterKey}
            publicKey={status.publicKey}
            requesting={pending}
            onRequest={register}
          />
          <MasterKeyRecovery own={masterKey.own} state={masterKey.state} />
        </>
      )}
      <RegisteredDevices
        except={status.state === 'not-enrolled' ? undefined : status.publicKey}
        // With a damaged record, this computer cannot be told from the others.
        others={status.state !== 'unavailable' || !!status.publicKey}
        sharing={masterKey.pending}
        onShare={registered && masterKey.state === 'ready' ? masterKey.share : undefined}
      />
    </>
  );
};

export default DeviceSecurity;
