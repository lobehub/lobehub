'use client';

import { Center, ErrorBoundary, Spin } from '@lobehub/ui';
import { lazy, type ReactNode, Suspense } from 'react';

// The kernel and its editor are several megabytes; nothing loads them until a deck opens.
const Editor = lazy(() => import('./Editor'));

interface SlidesEditorProps {
  /** Shown when the deck cannot be opened for editing: the read-only preview. */
  fallback: ReactNode;
  fileId: string;
}

const SlidesEditor = ({ fallback, fileId }: SlidesEditorProps) => (
  <ErrorBoundary fallbackRender={() => fallback} resetKeys={[fileId]}>
    <Suspense
      fallback={
        <Center height={'100%'} width={'100%'}>
          <Spin size={'large'} />
        </Center>
      }
    >
      <Editor fallback={fallback} fileId={fileId} key={fileId} />
    </Suspense>
  </ErrorBoundary>
);

export default SlidesEditor;
