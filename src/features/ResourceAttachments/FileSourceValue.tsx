'use client';

import { Button, Flexbox, Icon } from '@lobehub/ui';
import { HardDriveIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import type { FileOwnerType } from '@/types/files';

import { saveAttachmentToDrive } from './actions';
import { ownerCategory } from './tabs';

interface FileSourceValueProps {
  fileId: string;
  ownerType?: FileOwnerType | null;
  /** The uploader; only they can save the file to their Drive. */
  userId?: string | null;
}

/**
 * The 来源 of a file in its detail: the Drive, or the kind of place it was
 * uploaded for. An uploader can move their attachment into the Drive, except a
 * file a system object keeps.
 */
const FileSourceValue = memo<FileSourceValueProps>(({ fileId, ownerType, userId }) => {
  const { t } = useTranslation('file');
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const category = saved ? undefined : ownerCategory(ownerType);
  if (!category) return <>{t('docs.section.drive')}</>;

  return (
    <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
      <span>{t(`attachments.category.${category}`)}</span>
      {/* A system object's file (artboard, recording, skill…) stays with that object. */}
      {userId === currentUserId && category !== 'other' && (
        <Button
          icon={<Icon icon={HardDriveIcon} />}
          loading={saving}
          size={'small'}
          onClick={async () => {
            setSaving(true);
            setSaved(await saveAttachmentToDrive(fileId));
            setSaving(false);
          }}
        >
          {t('attachments.saveToDrive')}
        </Button>
      )}
    </Flexbox>
  );
});

FileSourceValue.displayName = 'FileSourceValue';

export default FileSourceValue;
