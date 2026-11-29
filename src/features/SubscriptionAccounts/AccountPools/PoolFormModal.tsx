'use client';

import { Button, createModal, Flexbox, Input, TextArea, toast, useModalContext } from '@lobehub/ui';
import { t as translate } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { type QuotaPool, useAgentQuotaStore } from '@/store/agentQuota';

interface PoolFormProps {
  pool?: Pick<QuotaPool, 'description' | 'id' | 'name'>;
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
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim();

  const save = async () => {
    if (!trimmed) return;
    setSaving(true);
    try {
      const value = { description: description.trim() || null, name: trimmed };
      if (pool) await updateQuotaPool({ id: pool.id, ...value });
      else await createQuotaPool(value);
      close();
    } catch {
      toast.error(t('subscriptionAccounts.pools.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox gap={12}>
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
        <Button disabled={!trimmed} loading={saving} type={'primary'} onClick={() => void save()}>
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
