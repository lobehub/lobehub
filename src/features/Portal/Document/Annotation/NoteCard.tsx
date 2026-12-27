'use client';

import { ActionIcon, Button, Flexbox, TextArea } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Trash2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useEventCallback } from '@/hooks/useEventCallback';
import { sx } from '@/styles/sx';

import { annotationActions, type OpenAnnotation } from './store';

export const NOTE_CARD_WIDTH = 300;

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorder,
    borderRadius: 12,
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: cssVar.boxShadowSecondary,
    padding: 12,
    position: 'absolute',
    zIndex: 11,
  },
});

interface NoteCardProps {
  defaultNote: string;
  documentId: string;
  position: { left: number; top: number; width: number };
  target: OpenAnnotation;
}

/** The note on one run, written right below it. */
const NoteCard = ({ defaultNote, documentId, position, target }: NoteCardProps) => {
  const { t } = useTranslation(['chat', 'common']);
  const ref = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState(defaultNote);

  const save = useEventCallback(() => {
    annotationActions.save(documentId, target, note);
    annotationActions.close();
  });

  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
    // Anything pressed outside keeps what was written, the panel's close button included.
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) save();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [save]);

  return (
    <Flexbox ref={ref} {...sx(styles.card, position)} gap={8}>
      <TextArea
        autoFocus
        aria-label={t('agentDocument.annotation.action')}
        autoSize={{ maxRows: 8, minRows: 2 }}
        placeholder={t('agentDocument.annotation.placeholder')}
        resize={false}
        style={{ padding: 0 }}
        value={note}
        variant={'borderless'}
        onChange={(event) => setNote(event.target.value)}
        // Reopened to add to it, so start after what is already there.
        onFocus={(event) => event.target.setSelectionRange(note.length, note.length)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            // The panel and the conversation also close on Escape.
            event.preventDefault();
            event.stopPropagation();
            annotationActions.close();
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            save();
          }
        }}
      />
      <Flexbox horizontal align={'center'} gap={8} justify={'flex-end'}>
        {'id' in target && (
          <ActionIcon
            icon={Trash2Icon}
            size={'small'}
            title={t('agentDocument.annotation.delete')}
            onClick={() => {
              annotationActions.remove(documentId, [target.id]);
              annotationActions.close();
            }}
          />
        )}
        <Button disabled={!note.trim()} type={'primary'} onClick={save}>
          {t('save', { ns: 'common' })}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

export default NoteCard;
