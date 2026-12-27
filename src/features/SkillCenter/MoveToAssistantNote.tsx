'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import { openMoveToAssistantModal } from './MoveToAssistantModal';
import NoteBox from './NoteBox';
import type { Assistant } from './useAssistants';

interface MoveToAssistantNoteProps {
  assistant: Assistant;
  onMoved: () => void;
  skillId: string;
  title: string;
}

/** The way back of "Add to library", in the same place: makes a library skill the assistant's own. */
const MoveToAssistantNote = ({ assistant, onMoved, skillId, title }: MoveToAssistantNoteProps) => {
  const { t } = useTranslation('setting');

  return (
    <NoteBox row>
      <AgentAvatar
        agentId={assistant.id}
        avatar={assistant.avatar}
        background={assistant.backgroundColor}
        name={assistant.name}
        size={20}
      />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Text fontSize={13}>{t('skillCenter.toOwn.note', { name: assistant.name })}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t('skillCenter.toOwn.noteDesc', { name: assistant.name })}
        </Text>
      </Flexbox>
      <Button
        size={'small'}
        style={{ flex: 'none' }}
        variant={'secondary'}
        onClick={() => openMoveToAssistantModal({ assistant, onMoved, skillId, title })}
      >
        {t('skillCenter.toOwn.action')}
      </Button>
    </NoteBox>
  );
};

MoveToAssistantNote.displayName = 'MoveToAssistantNote';

export default MoveToAssistantNote;
