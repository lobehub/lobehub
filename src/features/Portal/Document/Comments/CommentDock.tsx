'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Composer from '@/features/PageEditor/DocumentComments/Composer';
import { useDocumentComments } from '@/features/PageEditor/DocumentComments/context';
import WideScreenContainer from '@/features/WideScreenContainer';
import { usePermission } from '@/hooks/usePermission';

import { useDocumentViewFullPage } from '../documentViewContext';
import { handoffActions } from './handoffStore';
import HandoffStrip from './HandoffStrip';
import { useHandoffTarget } from './handoffTarget';

const styles = stylex.create({
  /** The body fades out above it instead of being cut at its top edge. */
  dock: {
    'position': 'relative',
    'flexShrink': 0,
    'paddingBlockEnd': 12,
    'paddingInline': 16,
    '::before': {
      pointerEvents: 'none',
      content: '""',
      position: 'absolute',
      insetBlockEnd: '100%',
      insetInline: 0,
      height: 24,
      backgroundImage: `linear-gradient(to top, ${cssVar.colorBgContainer}, transparent)`,
    },
  },
  /** The centered column brings the side padding. */
  dockFull: { paddingInline: 0 },
});

/** Always at hand below the body: a comment on the whole document, and what the agent lacks. */
const CommentDock = () => {
  const { t } = useTranslation('chat');
  const comments = useDocumentComments();
  const { allowed: canComment } = usePermission('create_content');
  const target = useHandoffTarget();
  const fullPage = useDocumentViewFullPage();
  const [publishedId, setPublishedId] = useState<string | null>(null);
  const threads = comments?.documentThreads.items;
  const paneRef = comments?.paneRef;

  useEffect(() => {
    if (!publishedId) return;
    // It lands at the end of the document, which is seldom what is on screen.
    const card = paneRef?.current?.querySelector(
      `[data-document-comment-id="${CSS.escape(publishedId)}"]`,
    );
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setPublishedId(null);
  }, [paneRef, publishedId, threads]);

  if (!comments || !canComment) return null;
  const { anchors, documentId, handleCreate } = comments;

  const composer = (
    <Composer
      dock
      documentId={documentId}
      header={<HandoffStrip comments={comments} />}
      key={documentId}
      placeholder={t('agentDocument.comment.pagePlaceholder')}
      onSubmit={async (input) => {
        const { id } = await handleCreate(input);
        if (target) handoffActions.mark(documentId, id);
        setPublishedId(id);
      }}
    />
  );

  return (
    // Outside the scroll container, so a press here has to close an open card itself.
    <div
      {...stylex.props(styles.dock, fullPage && styles.dockFull)}
      onPointerDown={() => anchors.selectRoot(null)}
    >
      {/* As wide as the text above it. */}
      {fullPage ? <WideScreenContainer>{composer}</WideScreenContainer> : composer}
    </div>
  );
};

export default CommentDock;
