'use client';

import {
  passkeyConfirmCode,
  passkeyRequestId,
  sealPasskeyAnswer,
} from '@lobechat/device-key/passkey';
import { Alert, Block, Button, Flexbox, Skeleton, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import AsyncError from '@/components/AsyncError';
import { getPasskeyAssertionOptions, useListPasskeys } from '@/libs/better-auth/auth-client';
import { isPasskeySupported } from '@/libs/better-auth/utils/passkey';
import { deviceKeyService } from '@/services/deviceKey';

import type { PasskeyItem } from '../../profile/features/PasskeyRow/usePasskeys';
import { useMasterKeyShares } from '../useMasterKeyShares';
import { deriveFromPasskey } from './derive';

const PASSKEY_SETTINGS = '/settings/profile#profile-passkey';

const styles = stylex.create({
  card: { maxWidth: 480 },
  code: { letterSpacing: '0.2em' },
});

type Outcome = 'done' | 'ended' | 'failed' | 'unsupported';

/**
 * Answers an app that cannot use the passkeys of this website: has one derive a secret, and sends
 * that encrypted for the app. Neither the secret nor the master key is kept here.
 */
const PasskeyRequest = ({ id }: { id: string }) => {
  const { t } = useTranslation('setting');
  const passkeys = useListPasskeys();
  const account = useMasterKeyShares();
  const request = useSWR(
    ['passkey-request-page', id],
    // Wrapped, because nothing is an answer too: the request is gone.
    async () => {
      const found = await deviceKeyService.getPasskeyRequest(id);
      // The ID came with the address, so a server cannot have another key answered to.
      return { found: found && passkeyRequestId(found.encryptionKey) === id ? found : undefined };
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  // Fetched before the button is pressed: some browsers only ask for a passkey right after that.
  const options = useSWR('passkey-assertion-options', getPasskeyAssertionOptions, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();

  const error = request.error || options.error || passkeys.error || account.error;
  if (error)
    return (
      <AsyncError
        error={error}
        variant={'block'}
        onRetry={() => {
          void request.mutate();
          void options.mutate();
          void account.mutate();
          void passkeys.refetch();
        }}
      />
    );
  if (!request.data || !options.data || !account.data || passkeys.isPending)
    return <Skeleton height={180} width={480} />;

  const { found } = request.data;
  if (outcome === 'done')
    return (
      <Alert
        showIcon
        description={t('deviceSecurity.recovery.page.doneDesc')}
        title={t('deviceSecurity.recovery.page.done')}
        type={'success'}
        variant={'filled'}
      />
    );
  if (!found || found.answer)
    return (
      <Alert
        showIcon
        description={t('deviceSecurity.recovery.page.goneDesc')}
        title={t('deviceSecurity.recovery.page.gone')}
        type={'warning'}
        variant={'filled'}
      />
    );

  const adds = found.purpose === 'add';
  const enrolled = new Set(
    account.data.recoveryMethods.filter(({ kind }) => kind === 'passkey').map(({ id }) => id),
  );
  const all = ((passkeys.data ?? []) as PasskeyItem[]).filter(({ legacy }) => !legacy);
  // A passkey that was deleted from the account does not recover anything.
  const usable = all.filter(({ credentialID }) => enrolled.has(credentialID) !== adds);

  const answer = async () => {
    setPending(true);
    setOutcome(undefined);
    try {
      const result = await deriveFromPasskey(
        options.data!,
        usable.map(({ credentialID }) => credentialID),
      );
      if (result.state !== 'derived') return setOutcome(result.state);
      const { credentialId, derived } = result;
      const name = usable.find((item) => item.credentialID === credentialId)?.name ?? '';
      const sealed = await sealPasskeyAnswer(found.encryptionKey, { credentialId, derived, name });
      derived.fill(0);
      await deviceKeyService.answerPasskeyRequest(id, sealed);
      setOutcome('done');
    } catch (error) {
      console.error('[PasskeyRequest]', error);
      setOutcome('failed');
    } finally {
      setPending(false);
    }
  };

  const problem = () => {
    if (!isPasskeySupported()) return t('deviceSecurity.recovery.page.noBrowserSupport');
    if (usable.length > 0) return undefined;
    if (!adds) return t('deviceSecurity.recovery.page.noneToRecover');
    return all.length > 0
      ? t('deviceSecurity.recovery.page.allAdded')
      : t('deviceSecurity.recovery.page.none');
  };
  const blocked = problem();
  const managePasskeys = (
    <Button href={PASSKEY_SETTINGS}>{t('deviceSecurity.recovery.page.managePasskeys')}</Button>
  );

  return (
    <Flexbox gap={16} {...stylex.props(styles.card)}>
      <Flexbox gap={4}>
        <Text as={'h2'} fontSize={16} weight={600}>
          {t(
            adds
              ? 'deviceSecurity.recovery.page.addTitle'
              : 'deviceSecurity.recovery.page.recoverTitle',
          )}
        </Text>
        <Text type={'secondary'}>
          {t(
            adds
              ? 'deviceSecurity.recovery.page.addDesc'
              : 'deviceSecurity.recovery.page.recoverDesc',
            { name: found.name },
          )}
        </Text>
      </Flexbox>
      <Block padding={16} variant={'filled'}>
        <Flexbox align={'center'} gap={4}>
          <Text fontSize={12} type={'secondary'}>
            {t('deviceSecurity.recovery.passkey.confirmCode')}
          </Text>
          <Text fontSize={24} weight={600} {...stylex.props(styles.code)}>
            {passkeyConfirmCode(found.encryptionKey)}
          </Text>
        </Flexbox>
      </Block>
      <Text>{t('deviceSecurity.recovery.page.compare')}</Text>
      {blocked ? (
        <Alert showIcon title={blocked} type={'warning'} variant={'filled'} />
      ) : (
        outcome && (
          <Alert
            showIcon
            title={t(`deviceSecurity.recovery.page.${outcome}`)}
            type={outcome === 'ended' ? 'info' : 'error'}
            variant={'filled'}
            description={
              outcome === 'unsupported'
                ? t('deviceSecurity.recovery.page.unsupportedDesc')
                : undefined
            }
          />
        )
      )}
      <Flexbox horizontal gap={8}>
        {!blocked && (
          <Button loading={pending} type={'primary'} onClick={answer}>
            {t('deviceSecurity.recovery.page.confirm')}
          </Button>
        )}
        {(blocked || outcome === 'unsupported') && managePasskeys}
      </Flexbox>
    </Flexbox>
  );
};

export default PasskeyRequest;
