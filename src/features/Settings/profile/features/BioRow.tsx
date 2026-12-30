'use client';

import { Flexbox, Input, Spin } from '@lobehub/ui';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { saveToast } from '@/store/utils/saveToast';

import ProfileRow from './ProfileRow';

const BIO_MAX_LENGTH = 160;

const BioRow = () => {
  const { t } = useTranslation('auth');
  const bio = useUserStore(userProfileSelectors.bio);
  const updateBio = useUserStore((s) => s.updateBio);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSave = async () => {
    const value = (inputRef.current?.value ?? '').trim();
    if (value === bio) return;

    try {
      setSaving(true);
      await updateBio(value);
    } catch (error) {
      console.error('Failed to update bio:', error);
      saveToast(error, { retry: () => void handleSave(), title: t('profile.saveError') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ProfileRow anchor={'profile-bio'} label={t('profile.bio')}>
      <Flexbox horizontal align="center" gap={8}>
        {saving && <Spin size="small" style={{ opacity: 0.5 }} />}
        <Input
          defaultValue={bio}
          disabled={saving}
          key={bio}
          maxLength={BIO_MAX_LENGTH}
          placeholder={t('profile.bioPlaceholder')}
          ref={inputRef}
          variant="filled"
          onBlur={() => void handleSave()}
          onPressEnter={() => void handleSave()}
        />
      </Flexbox>
    </ProfileRow>
  );
};

export default BioRow;
