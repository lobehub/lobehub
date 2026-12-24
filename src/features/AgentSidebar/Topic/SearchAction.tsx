import { ActionIcon } from '@lobehub/ui';
import { SearchIcon } from 'lucide-react';
import { memo, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { useGlobalStore } from '@/store/global';

export const SearchAction = memo(() => {
  const { t } = useTranslation('topic');
  const toggleCommandMenu = useGlobalStore((s) => s.toggleCommandMenu);

  return (
    <ActionIcon
      aria-label={t('actions.searchTopic')}
      icon={SearchIcon}
      size={'small'}
      title={t('actions.searchTopic')}
      onClick={(e: MouseEvent) => {
        // Stop the click from toggling the accordion header.
        e.stopPropagation();
        toggleCommandMenu(true, { mode: 'search', typeFilter: 'topic' });
      }}
    />
  );
});

SearchAction.displayName = 'TopicSearchAction';

export default SearchAction;
