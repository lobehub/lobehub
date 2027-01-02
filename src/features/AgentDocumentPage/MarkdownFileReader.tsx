'use client';

import { Flexbox } from '@lobehub/ui';
import type { ReactNode } from 'react';
import { memo, useMemo, useRef } from 'react';

import { PageFindContext, usePageFindBar } from '@/features/PageEditor/PageFind';
import DocumentBody from '@/features/Portal/Document/Body';
import { DocumentViewProvider } from '@/features/Portal/Document/documentViewContext';
import DocumentWrapper from '@/features/Portal/Document/Wrapper';
import { useRegisterFilesHotkeys } from '@/hooks/useHotkeys';

interface MarkdownFileReaderProps {
  agentDocumentId?: string;
  documentId: string;
  header: ReactNode;
}

/** The full page of a Markdown file kept in one code block, while it is only being read. */
const MarkdownFileReader = memo<MarkdownFileReaderProps>(
  ({ agentDocumentId, documentId, header }) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const { bar, bodyRootRef, openFind } = usePageFindBar({
      documentId,
      hostRef,
      scrollContainerRef: scrollRef,
    });
    useRegisterFilesHotkeys();
    const view = useMemo(
      () => ({ agentDocumentId, documentId, fullPage: true }),
      [agentDocumentId, documentId],
    );

    return (
      <DocumentViewProvider value={view}>
        <DocumentWrapper>
          <PageFindContext value={openFind}>
            {header}
            <Flexbox flex={1} ref={hostRef} style={{ minHeight: 0, position: 'relative' }}>
              <DocumentBody bodyRef={bodyRootRef} scrollRef={scrollRef} />
              {bar}
            </Flexbox>
          </PageFindContext>
        </DocumentWrapper>
      </DocumentViewProvider>
    );
  },
);

MarkdownFileReader.displayName = 'MarkdownFileReader';

export default MarkdownFileReader;
