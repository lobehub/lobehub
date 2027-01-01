'use client';

import { ActionIcon } from '@lobehub/ui';
import { SquarePenIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { usePermission } from '@/hooks/usePermission';
import { useHeaderActionSize } from '@/styles/density';

/** Header action of a document that is open for reading. */
const StartEditingButton = memo<{ onClick: () => void }>(({ onClick }) => {
  const { t } = useTranslation('common');
  const { allowed } = usePermission('edit_own_content');
  const size = useHeaderActionSize(true);

  if (!allowed) return null;

  return <ActionIcon icon={SquarePenIcon} size={size} title={t('edit')} onClick={onClick} />;
});

StartEditingButton.displayName = 'StartEditingButton';

export default StartEditingButton;
