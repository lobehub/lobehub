'use client';

import { ACCOUNT_POOL_PROVIDERS, type AccountPoolProvider } from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  Input,
  Select,
  Text,
  TextArea,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { t as translate } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { type QuotaPool, useAgentQuotaStore } from '@/store/agentQuota';

import { PROVIDER_NAME, providerAvatar } from '../AccountRow';

interface PoolFormProps {
  pool?: Pick<QuotaPool, 'description' | 'id' | 'name' | 'provider'>;
}

const PoolForm = ({ pool }: PoolFormProps) => {
  const { t } = useTranslation('setting');
  const { close } = useModalContext();
  const [createQuotaPool, updateQuotaPool] = useAgentQuotaStore((s) => [
    s.createQuotaPool,
    s.updateQuotaPool,
  ]);
  const [name, setName] = useState(pool?.name ?? '');
  const [description, setDescription] = useState(pool?.description ?? '');
  const [provider, setProvider] = useState<AccountPoolProvider>(
    (pool?.provider as AccountPoolProvider | undefined) ?? ACCOUNT_POOL_PROVIDERS[0],
  );
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim();

  const save = async () => {
    if (!trimmed) return;
    setSaving(true);
    try {
      const value = { description: description.trim() || null, name: trimmed };
      if (pool) await updateQuotaPool({ id: pool.id, ...value });
      else await createQuotaPool({ ...value, provider });
      close();
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox gap={12}>
      {/* The type is fixed at creation: members and bound agents are all of it. */}
      <Flexbox gap={4}>
        <Select
          disabled={!!pool}
          value={provider}
          variant={'filled'}
          options={ACCOUNT_POOL_PROVIDERS.map((value) => ({
            label: (
              <Flexbox horizontal align={'center'} gap={8}>
                {providerAvatar(value, 18)}
                {PROVIDER_NAME[value]}
              </Flexbox>
            ),
            value,
          }))}
          onChange={(value) => setProvider(value as AccountPoolProvider)}
        />
        <Text fontSize={12} type={'secondary'}>
          {t('subscriptionAccounts.pools.form.providerHint', {
            provider: PROVIDER_NAME[provider],
          })}
        </Text>
      </Flexbox>
      <Input
        autoFocus
        maxLength={255}
        placeholder={t('subscriptionAccounts.pools.form.namePlaceholder')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onPressEnter={() => void save()}
      />
      <TextArea
        autoSize={{ maxRows: 4, minRows: 2 }}
        maxLength={2000}
        placeholder={t('subscriptionAccounts.pools.form.descriptionPlaceholder')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button onClick={() => close()}>{t('cancel', { ns: 'common' })}</Button>
        <Button
          disabled={!trimmed}
          loading={saving}
          variant={'primary'}
          onClick={() => void save()}
        >
          {pool ? t('save', { ns: 'common' }) : t('subscriptionAccounts.pools.create')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

/** Create a pool, or rename / re-describe `pool`. */
export const openPoolFormModal = (pool?: PoolFormProps['pool']) =>
  createModal({
    content: <PoolForm pool={pool} />,
    footer: null,
    maskClosable: true,
    title: translate(
      pool
        ? 'subscriptionAccounts.pools.form.editTitle'
        : 'subscriptionAccounts.pools.form.createTitle',
      { ns: 'setting' },
    ),
    width: 420,
  });
