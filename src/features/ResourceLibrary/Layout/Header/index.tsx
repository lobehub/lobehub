'use client';

import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import SortDropdown from '@/features/ResourceManager/components/Explorer/ToolBar/SortDropdown';
import AddButton from '@/features/ResourceManager/components/Header/AddButton';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';

import LibraryFavoriteButton from './LibraryFavoriteButton';
import LibraryHead from './LibraryHead';
import LibrarySearchBar from './LibrarySearchBar';
import LibrarySettingsButton from './LibrarySettingsButton';
import { useActiveLibraryId } from './useActiveLibraryId';

const Header = memo(() => {
  const id = useActiveLibraryId();
  const { t } = useTranslation('common');
  const isAgentLibrary = useKnowledgeBaseStore((s) =>
    Boolean(knowledgeBaseSelectors.getKnowledgeBaseById(id)(s)?.agent),
  );
  return (
    <>
      <SideBarHeaderLayout
        backTo={isAgentLibrary ? '/resource/library?tab=agents' : '/resource'}
        left={<LibraryHead id={id} />}
        breadcrumb={[
          {
            href: `/resource/library/${id}`,
            title: t('tab.resource'),
          },
        ]}
        right={
          <>
            <LibraryFavoriteButton id={id} />
            <LibrarySettingsButton id={id} />
          </>
        }
      />
      {/*
        Search + create stay reachable from the sidebar no matter what the
        content area shows. The Explorer toolbar carries the same actions, but
        it is covered as soon as a page or file is opened, which left no way
        to add or find anything without backing out of the document first.

        This "+" sits beside the library name, so it creates at the library's
        root rather than in whatever folder the URL happens to be in; each
        folder row carries its own "+" for creating inside that folder.
      */}
      <Flexbox horizontal align={'center'} gap={4} paddingBlock={'0 8px'} paddingInline={8}>
        <LibrarySearchBar />
        <SortDropdown />
        <AddButton iconOnly rootLevel />
      </Flexbox>
    </>
  );
});

export default Header;
