'use client';

import { ActionIcon, Button, confirmModal, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { KeyRound, PencilLine, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { openRenameModal } from '@/components/RenameModal';
import SkeletonBar from '@/components/Skeleton/Bar';
import { ICON_SIZE } from '@/const/iconSize';
import { isPasskeySupported } from '@/libs/better-auth/utils/passkey';

import ProfileRow from '../ProfileRow';
import { type PasskeyItem, usePasskeys } from './usePasskeys';

const PASSKEY_NAME_MAX_LENGTH = 64;

const styles = stylex.create({
  add: { alignSelf: 'flex-start' },
  icon: { flexShrink: 0 },
  info: { flex: '1', minWidth: '0' },
  list: { flex: '1', minWidth: '0' },
});

const PasskeyRow = () => {
  const { t } = useTranslation(['auth', 'common']);
  const {
    addPasskey,
    adding,
    deletePasskey,
    error,
    isLoading,
    isRecovery,
    passkeys,
    refetch,
    renamePasskey,
  } = usePasskeys();

  const getName = (item: PasskeyItem) => item.name || t('profile.passkey.unnamed');

  const getDates = (item: PasskeyItem) =>
    [
      item.createdAt &&
        t('profile.passkey.createdAt', { date: dayjs(item.createdAt).format('YYYY-MM-DD') }),
      // Unknown until the next sign-in with it, so say nothing rather than "never used".
      item.lastUsedAt &&
        t('profile.passkey.lastUsedAt', { date: dayjs(item.lastUsedAt).format('YYYY-MM-DD') }),
    ]
      .filter(Boolean)
      .join(' · ');

  const handleRename = (item: PasskeyItem) =>
    openRenameModal({
      defaultValue: item.name ?? '',
      maxLength: PASSKEY_NAME_MAX_LENGTH,
      onSave: (name) => renamePasskey(item.id, name),
      title: t('profile.passkey.rename.title'),
    });

  const handleDelete = (item: PasskeyItem) =>
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: [
        t('profile.passkey.delete.description', { name: getName(item) }),
        isRecovery(item.credentialID) && t('profile.passkey.delete.recovery'),
      ]
        .filter(Boolean)
        .join(' '),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      onOk: () => deletePasskey(item.id),
      title: t('profile.passkey.delete.title'),
    });

  const renderContent = () => {
    if (isLoading) return <SkeletonBar height={22} width={160} />;
    // Never shown as an empty list: that would invite adding a passkey that already exists.
    if (error)
      return (
        <AsyncError
          align={'start'}
          error={error}
          title={t('profile.passkey.loadFailed')}
          variant={'inline'}
          onRetry={() => refetch()}
        />
      );

    return (
      <Flexbox gap={12} {...stylex.props(styles.list)}>
        {passkeys.length === 0 && (
          <Text fontSize={12} type={'secondary'}>
            {t('profile.passkey.empty')}
          </Text>
        )}
        {passkeys.map((item) => (
          <Flexbox horizontal align={'center'} gap={8} key={item.id}>
            <Icon icon={KeyRound} size={ICON_SIZE.md} {...stylex.props(styles.icon)} />
            <Flexbox gap={2} {...stylex.props(styles.info)}>
              <Flexbox horizontal align={'center'} gap={6}>
                <Text ellipsis>{getName(item)}</Text>
                {item.legacy && (
                  <Tag color={'warning'} size={'small'}>
                    {t('profile.passkey.legacy.tag')}
                  </Tag>
                )}
              </Flexbox>
              <Text fontSize={12} type={'secondary'}>
                {getDates(item)}
              </Text>
            </Flexbox>
            <ActionIcon
              aria-label={t('profile.passkey.rename.title')}
              icon={PencilLine}
              size={'small'}
              title={t('profile.passkey.rename.title')}
              onClick={() => handleRename(item)}
            />
            <ActionIcon
              aria-label={t('profile.passkey.delete.title')}
              icon={Trash2}
              size={'small'}
              title={t('profile.passkey.delete.title')}
              onClick={() => handleDelete(item)}
            />
          </Flexbox>
        ))}
        {passkeys.some((item) => item.legacy) && (
          <Text fontSize={12} type={'secondary'}>
            {/* Deleting the only passkeys would leave the person without one, so add first. */}
            {passkeys.every((item) => item.legacy)
              ? t('profile.passkey.legacy.hint')
              : t('profile.passkey.legacy.hintDelete')}
          </Text>
        )}
        {isPasskeySupported() ? (
          <Button
            icon={<Icon icon={Plus} />}
            loading={adding}
            size={'small'}
            onClick={addPasskey}
            {...stylex.props(styles.add)}
          >
            {t('profile.passkey.add.button')}
          </Button>
        ) : (
          <Text fontSize={12} type={'secondary'}>
            {t('profile.passkey.unsupported')}
          </Text>
        )}
      </Flexbox>
    );
  };

  return (
    <ProfileRow anchor={'profile-passkey'} label={t('profile.passkey.title')}>
      {renderContent()}
    </ProfileRow>
  );
};

export default PasskeyRow;
