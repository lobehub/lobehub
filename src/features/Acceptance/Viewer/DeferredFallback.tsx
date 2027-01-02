'use client';

import { Flexbox } from '@lobehub/ui';

import ArticleSketch from '@/components/Skeleton/Sketch/Article';

/** Fills the slot a lazily loaded view will occupy, so the frame never goes blank. */
const DeferredFallback = () => (
  <Flexbox height={'100%'} style={{ minHeight: 240 }} width={'100%'}>
    <ArticleSketch />
  </Flexbox>
);

export default DeferredFallback;
