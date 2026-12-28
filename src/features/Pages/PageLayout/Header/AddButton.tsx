'use client';

import { ActionIcon } from '@lobehub/ui';
import { SquarePenIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useBusinessDocumentCountLimit } from '@/business/client/hooks/useBusinessDocumentCountLimit';
import { usePermission } from '@/hooks/usePermission';
import { pageActions } from '@/store/page';
import { useHeaderActionSize } from '@/styles/density';

const AddButton = memo(() => {
  const { t } = useTranslation('file');
  const headerActionSize = useHeaderActionSize(true);
  const { allowed: canCreate } = usePermission('create_content');
  const { limit, onLimitReached, used } = useBusinessDocumentCountLimit();

  const handleNewDocument = () => {
    if (!canCreate) return;
    if (limit !== undefined && used !== undefined && used >= limit && onLimitReached) {
      onLimitReached();
      return;
    }

    const untitledTitle = t('pageList.untitled');
    void pageActions.createNewPage(untitledTitle).catch((error) => {
      console.error('[AddButton] Failed to create page:', error);
    });
  };

  return (
    <ActionIcon
      disabled={!canCreate}
      icon={SquarePenIcon}
      size={headerActionSize}
      title={t('header.newPageButton')}
      onClick={handleNewDocument}
    />
  );
});

export default AddButton;
