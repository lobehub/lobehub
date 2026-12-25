'use client';

import { Button, cssVar, Empty } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { SearchXIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';

import { libraryCardStyles } from './LibraryCard';

/** Same columns as the cards, so nothing moves when they arrive. */
export const GallerySkeleton = ({ itemHeight }: { itemHeight: number }) => (
  <div aria-busy {...stylex.props(libraryCardStyles.grid)}>
    {Array.from({ length: 8 }).map((_, index) => (
      <SkeletonBar height={itemHeight} key={index} radius={cssVar.borderRadiusLG} />
    ))}
  </div>
);

export const GalleryNoMatch = ({ onClear }: { onClear: () => void }) => {
  const { t } = useTranslation('file');

  return (
    <Empty
      action={<Button onClick={onClear}>{t('docs.library.search.clear')}</Button>}
      description={t('docs.library.search.noMatchDesc')}
      icon={SearchXIcon}
      title={t('docs.library.search.noMatch')}
    />
  );
};
