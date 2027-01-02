'use client';

import type { MasterKeyShare } from '@lobechat/electron-client-ipc';
import { Alert, Button, confirmModal, Flexbox, Text, toast } from '@lobehub/ui';
import { Form, type FormFieldProps, useForm } from '@lobehub/ui/form';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FORM_STYLE } from '@/const/layoutTokens';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import type { PasskeyPurpose, RecoveryMethod } from '@/services/deviceKey';
import { SettingsTabs } from '@/store/global/initialState';

import { PASSKEY_REQUEST_PARAM } from '../const';
import RecoveryLevelTag from '../RecoveryLevelTag';
import type { MasterKeyState } from '../useMasterKey';
import { type RecoveryFailure, useMasterKeyRecovery } from '../useMasterKeyRecovery';
import { passkeyDoneKey, recoveryFailureKey } from './failure';
import { openPasskeyModal } from './PasskeyModal';
import { openRecoverWithCodeModal } from './RecoverWithCodeModal';
import { openRecoveryCodeModal } from './RecoveryCodeModal';

interface MasterKeyRecoveryProps {
  /** This computer's share of the master key. */
  own?: MasterKeyShare;
  /** Of the master key. Without it, the ways to recover are only listed. */
  state?: MasterKeyState;
}

/**
 * The ways to get the master key back without a device that has it. A computer that has the master
 * key adds and removes them; one that does not uses them.
 */
const MasterKeyRecovery = ({ own, state }: MasterKeyRecoveryProps) => {
  const { t } = useTranslation('setting');
  const form = useForm();
  const origin = useAppOrigin();
  const recovery = useMasterKeyRecovery(own);
  const [pending, setPending] = useState<'code' | 'passkey'>();
  const [failure, setFailure] = useState<{ kind: 'code' | 'passkey'; reason: RecoveryFailure }>();

  /** The passkey was asked for in this app, and did not do. It may still work in the browser. */
  const [notUsed, setNotUsed] = useState<{
    purpose: PasskeyPurpose;
    reason: 'ended' | 'unsupported';
  }>();

  const methods = recovery.methods ?? [];
  const passkeys = methods.filter(({ kind }) => kind === 'passkey');
  const code = methods.find(({ kind }) => kind === 'code');
  const manages = state === 'ready';
  const recovers = state === 'waiting' || state === 'broken';
  if (!manages && methods.length === 0) return null;

  const run = async (
    kind: 'code' | 'passkey',
    action: () => Promise<RecoveryFailure | undefined>,
  ) => {
    setPending(kind);
    setFailure(undefined);
    setNotUsed(undefined);
    const reason = await action();
    setPending(undefined);
    if (reason) setFailure({ kind, reason });
  };

  const openBrowser = (purpose: PasskeyPurpose) =>
    run('passkey', async () => {
      const request = await recovery.askForPasskey(purpose);
      if (!request) return 'save';
      const url = new URL(`/settings/${SettingsTabs.AdvancedSecurity}`, origin);
      url.searchParams.set(PASSKEY_REQUEST_PARAM, request.id);
      openPasskeyModal({
        onAnswer: purpose === 'add' ? recovery.addPasskey : recovery.recoverWithPasskey,
        purpose,
        request,
        url: url.href,
      });
    });

  const startPasskey = async (purpose: PasskeyPurpose) => {
    let browser = false;
    await run('passkey', async () => {
      const result = await recovery.usePasskeyHere(purpose);
      if (result.state === 'unavailable') browser = true;
      else if (result.state !== 'answered') setNotUsed({ purpose, reason: result.state });
      else if (result.failure) return result.failure;
      else toast.success(t(passkeyDoneKey(purpose)));
    });
    if (browser) await openBrowser(purpose);
  };

  const createCode = () =>
    run('code', async () => {
      const made = await recovery.createCode();
      if ('failure' in made) return made.failure;
      openRecoveryCodeModal(made);
    });

  const nameOf = ({ kind, name }: RecoveryMethod) =>
    kind === 'code'
      ? t('deviceSecurity.recovery.code.title')
      : name || t('deviceSecurity.recovery.passkey.unnamed');

  const confirmRemove = (method: RecoveryMethod) =>
    confirmModal({
      content: t(
        methods.length === 1
          ? 'deviceSecurity.recovery.remove.confirmLast'
          : 'deviceSecurity.recovery.remove.confirm',
      ),
      okButtonProps: { danger: true },
      okText: t('deviceSecurity.recovery.remove.action'),
      onOk: () => run(method.kind, () => recovery.remove(method)),
      title: t('deviceSecurity.recovery.remove.confirmTitle', { name: nameOf(method) }),
    });

  const dateOf = ({ createdAt }: RecoveryMethod) => dayjs(createdAt).format('YYYY-MM-DD');
  const labelOf = (kind: 'code' | 'passkey', text: string) => (
    <Flexbox horizontal align={'center'} gap={8}>
      <Text ellipsis>{text}</Text>
      <RecoveryLevelTag kind={kind} />
    </Flexbox>
  );
  const removeButton = (method: RecoveryMethod) => (
    <Button danger disabled={!!pending} onClick={() => confirmRemove(method)}>
      {t('deviceSecurity.recovery.remove.action')}
    </Button>
  );

  const fields: FormFieldProps[] = [];
  if (recovers) {
    if (passkeys.length > 0)
      fields.push({
        children: (
          <Button
            loading={pending === 'passkey'}
            type={'primary'}
            onClick={() => startPasskey('recover')}
          >
            {t('deviceSecurity.recovery.recover')}
          </Button>
        ),
        desc: passkeys.map(nameOf).join(' · '),
        label: labelOf('passkey', t('deviceSecurity.recovery.passkey.title')),
        minWidth: undefined,
      });
    if (code)
      fields.push({
        children: (
          <Button
            type={passkeys.length > 0 ? undefined : 'primary'}
            onClick={() => openRecoverWithCodeModal({ onRecover: recovery.recoverWithCode })}
          >
            {t('deviceSecurity.recovery.recover')}
          </Button>
        ),
        desc: t('deviceSecurity.recovery.code.createdAt', { date: dateOf(code) }),
        label: labelOf('code', t('deviceSecurity.recovery.code.title')),
        minWidth: undefined,
      });
  } else {
    if (manages)
      fields.push({
        children: (
          <Button
            disabled={pending === 'code'}
            loading={pending === 'passkey'}
            onClick={() => startPasskey('add')}
          >
            {t('deviceSecurity.recovery.passkey.add')}
          </Button>
        ),
        desc: t('deviceSecurity.recovery.passkey.desc'),
        label: labelOf('passkey', t('deviceSecurity.recovery.passkey.title')),
        minWidth: undefined,
      });
    for (const passkey of passkeys)
      fields.push({
        children: manages ? removeButton(passkey) : undefined,
        desc: t('deviceSecurity.recovery.passkey.addedAt', { date: dateOf(passkey) }),
        label: manages ? (
          <Text ellipsis>{nameOf(passkey)}</Text>
        ) : (
          labelOf('passkey', nameOf(passkey))
        ),
        minWidth: undefined,
      });
    if (manages || code)
      fields.push({
        children: manages ? (
          <Flexbox horizontal gap={8}>
            <Button
              disabled={pending === 'passkey'}
              loading={pending === 'code'}
              onClick={createCode}
            >
              {t(
                code
                  ? 'deviceSecurity.recovery.code.replace'
                  : 'deviceSecurity.recovery.code.create',
              )}
            </Button>
            {code && removeButton(code)}
          </Flexbox>
        ) : undefined,
        desc: [
          t('deviceSecurity.recovery.code.desc'),
          code && t('deviceSecurity.recovery.code.createdAt', { date: dateOf(code) }),
        ]
          .filter(Boolean)
          .join(' '),
        label: labelOf('code', t('deviceSecurity.recovery.code.title')),
        minWidth: undefined,
      });
  }

  const description = () => {
    if (recovers) return t('deviceSecurity.recovery.recoverDesc');
    return methods.length > 0
      ? t('deviceSecurity.recovery.desc')
      : t('deviceSecurity.recovery.emptyDesc');
  };

  return (
    <>
      {failure && (
        <Alert
          showIcon
          title={t(recoveryFailureKey(failure.reason, failure.kind))}
          type={'error'}
          variant={'filled'}
        />
      )}
      {notUsed && (
        <Alert
          showIcon
          type={'warning'}
          variant={'filled'}
          action={
            <Button onClick={() => openBrowser(notUsed.purpose)}>
              {t('deviceSecurity.recovery.passkey.openBrowser')}
            </Button>
          }
          description={t(
            notUsed.reason === 'ended'
              ? 'deviceSecurity.recovery.passkey.tryBrowser'
              : 'deviceSecurity.recovery.page.unsupportedDesc',
          )}
          title={t(
            notUsed.reason === 'ended'
              ? 'deviceSecurity.recovery.passkey.ended'
              : 'deviceSecurity.recovery.page.unsupported',
          )}
        />
      )}
      <Form
        collapsible={false}
        form={form}
        itemsType={'group'}
        variant={'filled'}
        items={[
          { children: fields, desc: description(), title: t('deviceSecurity.recovery.title') },
        ]}
        {...FORM_STYLE}
      />
    </>
  );
};

export default MasterKeyRecovery;
