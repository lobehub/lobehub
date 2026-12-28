'use client';

import {
  Button,
  createModal,
  Flexbox,
  type ModalInstance,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { t } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';
import { agentOwnedSkillActions } from '@/store/agentOwnedSkill';

import NoteBox from './NoteBox';
import { type Assistant, refreshAssistantModes } from './useAssistants';

type MoveBlocker = NonNullable<Awaited<ReturnType<typeof agentSkillService.checkMoveToAgentOwned>>>;

interface MoveToAssistantProps {
  assistant: Assistant;
  /** Runs once the skill belongs to the assistant. */
  onMoved: () => void;
  skillId: string;
  title: string;
}

type SkillUser = Extract<MoveBlocker, { kind: 'in-use' }>['agents'][number];

const Users = ({ users }: { users: SkillUser[] }) => {
  const { t: translate } = useTranslation('chat');
  return users.map(({ avatar, backgroundColor, id, name }) => (
    <Flexbox horizontal align={'center'} gap={8} key={id}>
      <AgentAvatar
        agentId={id}
        avatar={avatar ?? undefined}
        background={backgroundColor ?? undefined}
        name={name || translate('untitledAgent')}
        size={20}
      />
      <Text ellipsis>{name || translate('untitledAgent')}</Text>
    </Flexbox>
  ));
};

/** What has to be settled before the skill can move, with the agents that would lose it by name. */
const Blocker = ({ assistant, blocker }: { assistant: Assistant; blocker: MoveBlocker }) => {
  const { t: translate } = useTranslation('setting');

  if (blocker.kind !== 'in-use')
    return (
      <NoteBox>
        <Text>
          {translate(
            blocker.kind === 'name-taken'
              ? 'skillCenter.toOwn.nameTaken'
              : 'skillCenter.toOwn.otherMember',
            { name: assistant.name },
          )}
        </Text>
      </NoteBox>
    );

  const { agents, hidden } = blocker;
  const running = agents.filter((agent) => !agent.visitorsOnly);
  const visitorsOnly = agents.filter((agent) => agent.visitorsOnly);
  return (
    <>
      {running.length + hidden > 0 && (
        <NoteBox>
          <Text>{translate('skillCenter.toOwn.inUse', { count: running.length + hidden })}</Text>
          <Users users={running} />
          {hidden > 0 && (
            <Text fontSize={12} type={'secondary'}>
              {translate('skillCenter.toOwn.hidden', { count: hidden })}
            </Text>
          )}
        </NoteBox>
      )}
      {visitorsOnly.length > 0 && (
        <NoteBox>
          <Text>{translate('skillCenter.toOwn.visitors')}</Text>
          <Users users={visitorsOnly} />
          <Text fontSize={12} type={'secondary'}>
            {translate('skillCenter.toOwn.visitorsHow')}
          </Text>
        </NoteBox>
      )}
    </>
  );
};

const MoveToAssistantContent = ({ assistant, onMoved, skillId, title }: MoveToAssistantProps) => {
  const { t: translate } = useTranslation(['setting', 'common']);
  const { close } = useModalContext();
  const [moving, setMoving] = useState(false);
  const {
    data: blocker,
    error,
    isLoading,
    mutate: recheck,
  } = useClientDataSWR(['skill-move-to-assistant', assistant.id, skillId], () =>
    agentSkillService.checkMoveToAgentOwned({ agentId: assistant.id, id: skillId }),
  );

  const confirm = async () => {
    setMoving(true);
    try {
      await agentOwnedSkillActions.moveSkillToAgent({ agentId: assistant.id, skillId });
    } catch (e) {
      console.error('[Skills] Failed to make a skill the assistant’s own', e);
      // Someone may have turned it on elsewhere meanwhile: the note then says who.
      if (!(await recheck().catch(() => undefined)))
        toast.error(translate('skillCenter.toOwn.failed'));
      setMoving(false);
      return;
    }
    void refreshAssistantModes();
    toast.success(translate('skillCenter.toOwn.done', { name: assistant.name, skill: title }));
    close();
    onMoved();
  };

  return (
    <Flexbox gap={20}>
      <Flexbox gap={12}>
        <Text type={'secondary'}>
          {translate('skillCenter.toOwn.content', { name: assistant.name })}
        </Text>
        {error ? (
          <AsyncError error={error} variant={'inline'} onRetry={() => void recheck()} />
        ) : (
          blocker && <Blocker assistant={assistant} blocker={blocker} />
        )}
      </Flexbox>
      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button disabled={moving} onClick={close}>
          {translate('common:cancel')}
        </Button>
        <Button
          disabled={isLoading || !!error || !!blocker}
          loading={moving}
          variant={'primary'}
          onClick={() => void confirm()}
        >
          {translate('skillCenter.toOwn.action')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

MoveToAssistantContent.displayName = 'MoveToAssistantContent';

/** Confirms making a library skill one assistant's own. */
export const openMoveToAssistantModal = (props: MoveToAssistantProps): ModalInstance =>
  createModal({
    content: <MoveToAssistantContent {...props} />,
    footer: null,
    maskClosable: true,
    title: t('skillCenter.toOwn.title', { ns: 'setting', skill: props.title }),
    width: 'min(90vw, 440px)',
  });
