'use client';

import type { DevicePool } from '@lobechat/types';
import { Button, createModal, Flexbox, Input, TextArea, toast, useModalContext } from '@lobehub/ui';
import { t as translate } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDevicePoolStore } from '@/store/devicePool';

interface PoolFormProps {
  pool?: Pick<DevicePool, 'description' | 'id' | 'name'>;
}

const PoolForm = ({ pool }: PoolFormProps) => {
  const { t } = useTranslation('setting');
  const { close } = useModalContext();
  const [createDevicePool, updateDevicePool] = useDevicePoolStore((s) => [
    s.createDevicePool,
    s.updateDevicePool,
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
      if (pool) await updateDevicePool({ id: pool.id, ...value });
      else await createDevicePool(value);
      close();
    } catch {
      toast.error(t('devicePools.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox gap={12}>
      <Input
        autoFocus
        maxLength={255}
        placeholder={t('devicePools.form.namePlaceholder')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onPressEnter={() => void save()}
      />
      <TextArea
        autoSize={{ maxRows: 4, minRows: 2 }}
        maxLength={1000}
        placeholder={t('devicePools.form.descriptionPlaceholder')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button onClick={() => close()}>{t('cancel', { ns: 'common' })}</Button>
        <Button disabled={!trimmed} loading={saving} type={'primary'} onClick={() => void save()}>
          {pool ? t('save', { ns: 'common' }) : t('devicePools.create')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

/** Create a device pool, or rename / re-describe `pool`. */
export const openDevicePoolFormModal = (pool?: PoolFormProps['pool']) =>
  createModal({
    content: <PoolForm pool={pool} />,
    footer: null,
    maskClosable: true,
    title: translate(pool ? 'devicePools.form.editTitle' : 'devicePools.form.createTitle', {
      ns: 'setting',
    }),
    width: 420,
  });
