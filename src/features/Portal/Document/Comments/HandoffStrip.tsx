'use client';

import { ActionIcon, Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { DocumentCommentsState } from '@/features/PageEditor/DocumentComments/useDocumentCommentsState';
import { cacheScope } from '@/libs/replica';

import { handoffActions, handoffOf, remainingHandoff, useHandoffStore } from './handoffStore';
import { useHandoffTarget } from './handoffTarget';
import { useHandoff } from './useHandoff';

const styles = stylex.create({
  strip: { paddingBlockStart: 6, paddingInlineEnd: 8, paddingInlineStart: 14 },
  hint: { marginInlineStart: 8, color: cssVar.colorTextSecondary },
  text: { flex: '1', minWidth: 0 },
});

/** My comments the agent has not been given, and the step that puts them into the input. */
const HandoffStrip = ({ comments }: { comments: DocumentCommentsState }) => {
  const { t } = useTranslation('chat');
  const { documentId, documentThreads, listThreads } = comments;
  const target = useHandoffTarget();
  const marked = useHandoffStore(handoffOf(documentId, cacheScope.use()));
  const { handOff, pending } = useHandoff(documentId);
  const allLoaded =
    !comments.hasMoreListThreads &&
    !comments.isAnchoredLoading &&
    !documentThreads.isLoadingInitial &&
    !comments.anchoredError &&
    !documentThreads.error;
  const ids = useMemo(
    () => remainingHandoff(marked, { allLoaded, threads: listThreads }),
    [allLoaded, listThreads, marked],
  );
  if (ids.length === 0 || !target) return null;

  return (
    <Flexbox horizontal align={'center'} gap={8} {...stylex.props(styles.strip)}>
      <Text ellipsis fontSize={13} {...stylex.props(styles.text)}>
        {t('agentDocument.comment.handoff', { count: ids.length })}
        <span {...stylex.props(styles.hint)}>{t('agentDocument.comment.handoffHint')}</span>
      </Text>
      <Button loading={pending} size={'small'} onClick={() => void handOff(ids)}>
        {t('agentDocument.comment.addToChat')}
      </Button>
      <ActionIcon
        icon={XIcon}
        size={'small'}
        title={t('agentDocument.comment.skipHandoff')}
        onClick={() => handoffActions.unmark(documentId, marked)}
      />
    </Flexbox>
  );
};

export default HandoffStrip;
