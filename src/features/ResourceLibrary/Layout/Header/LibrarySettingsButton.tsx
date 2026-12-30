'use client';

import { ActionIcon } from '@lobehub/ui';
import { SettingsIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { librarySettingsPath } from '@/features/ResourceManager/utils/resourcePath';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { usePermission } from '@/hooks/usePermission';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import { useHeaderActionSize } from '@/styles/density';

/** Opens the library's settings. An agent's own library has none: the agent owns it. */
const LibrarySettingsButton = memo<{ id: string }>(({ id }) => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  const { pathname } = useActiveLocation();
  const size = useHeaderActionSize(true);
  const { allowed: canEdit } = usePermission('edit_own_content');
  const type = useKnowledgeBaseStore(
    (s) => knowledgeBaseSelectors.getKnowledgeBaseById(id)(s)?.type,
  );

  if (!canEdit || type === undefined || type === 'agent') return null;

  const path = librarySettingsPath(id);

  return (
    <ActionIcon
      active={pathname.endsWith(path)}
      icon={SettingsIcon}
      size={size}
      title={t('library.settings.entry')}
      onClick={() => navigate(path)}
    />
  );
});

LibrarySettingsButton.displayName = 'LibrarySettingsButton';

export default LibrarySettingsButton;
