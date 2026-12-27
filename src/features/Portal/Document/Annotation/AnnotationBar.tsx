'use client';

import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { usePortalDocumentTitleState } from '../titleContext';
import { usePortalDocumentHeaderActions } from '../usePortalDocumentHeader';
import { buildAnnotationMessage } from './message';
import { annotationActions, annotationsOf, useAnnotationStore } from './store';
import { useAnnotationTarget } from './target';

const styles = stylex.create({
  bar: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    flexShrink: 0,
    paddingBlock: 8,
    paddingInline: 16,
  },
  hint: {
    flex: '1',
    minWidth: 0,
  },
});

/** Unsent annotations of the document, and the step that puts them into the input beside it. */
const AnnotationBar = ({ documentId }: { documentId: string }) => {
  const { t } = useTranslation('chat');
  const annotations = useAnnotationStore(annotationsOf(documentId));
  const target = useAnnotationTarget();
  const { savedTitle, titleFallback } = usePortalDocumentTitleState();
  const { agentDocumentId, url } = usePortalDocumentHeaderActions();
  if (annotations.length === 0 || !target) return null;

  const addToInput = () => {
    const text = buildAnnotationMessage(annotations, {
      agentDocumentId,
      t,
      title: savedTitle || titleFallback,
      url,
    });
    if (!target(text)) {
      toast.error(t('agentDocument.annotation.noInput'));
      return;
    }
    // The input holds them now, for the person to edit and send.
    annotationActions.remove(
      documentId,
      annotations.map((item) => item.id),
    );
    toast.success(t('agentDocument.annotation.added'));
  };

  return (
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.bar)}>
      <Text weight={500}>
        {t('agentDocument.annotation.pending', { count: annotations.length })}
      </Text>
      <Text ellipsis {...stylex.props(styles.hint)} type={'secondary'}>
        {t('agentDocument.annotation.pendingHint')}
      </Text>
      <Button type={'primary'} onClick={addToInput}>
        {t('agentDocument.annotation.addToInput')}
      </Button>
    </Flexbox>
  );
};

export default AnnotationBar;
