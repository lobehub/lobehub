'use client';

import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import type { ConversationContext, GroupFlowHoldReason } from '@lobechat/types';
import { Button, DropdownMenu, Flexbox } from '@lobehub/ui';
import {
  ArrowRightLeftIcon,
  CheckIcon,
  PlayIcon,
  RotateCwIcon,
  SkipForwardIcon,
  Undo2Icon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useConversationStore } from '@/features/Conversation/store';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import FlowAvatar, { useFlowPersonName } from './FlowAvatar';
import { useFlowRuns } from './useFlowRuns';
import { useFlowTalk } from './useFlowTalk';

interface HoldActionsProps {
  context: ConversationContext;
  hold: GroupFlowHoldReason;
  run: FlowRun;
}

const HoldActions = memo<HoldActionsProps>(({ context, hold, run }) => {
  const { t } = useTranslation('agentGroup');
  const { focusComposer, refer, say } = useFlowTalk(context);
  const getName = useFlowPersonName(context.groupId);
  const members = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(context.groupId ?? '')(s)?.agents,
  );

  const current = run.steps[run.currentIndex];
  const number = run.currentIndex + 1;
  const title = current?.step.title;
  const next = run.steps[run.currentIndex + 1];

  /** Say what is wrong in your own words; the chip keeps the step. */
  const askForChange = () => {
    const isConfirm = current.step.type === 'confirm';
    const index = isConfirm ? Math.max(0, run.currentIndex - 1) : run.currentIndex;
    refer(run.steps[index].step, index + 1);
    focusComposer();
  };

  switch (hold) {
    case 'confirm': {
      return (
        <>
          <Button
            icon={CheckIcon}
            variant={'primary'}
            onClick={() => void say(t('flow.say.approve'))}
          >
            {t('flow.action.approve')}
          </Button>
          <Button icon={Undo2Icon} variant={'secondary'} onClick={askForChange}>
            {t('flow.action.sendBack')}
          </Button>
        </>
      );
    }
    case 'error': {
      const failed = current.members.filter((member) => member.status === 'error');
      const busy = new Set(current.members.map((member) => member.agentId));
      const substitutes = (members ?? []).filter(
        (agent) => !agent.isSupervisor && !busy.has(agent.id),
      );
      const names = failed
        .map((member) => getName(member.agentId))
        .join(t('flow.people.separator'));
      return (
        <>
          <Button
            icon={RotateCwIcon}
            variant={'primary'}
            onClick={() => void say(t('flow.say.retry', { names, number, title }))}
          >
            {t('flow.action.retry')}
          </Button>
          {substitutes.length > 0 && failed.length > 0 && (
            <DropdownMenu
              items={substitutes.map((agent) => ({
                icon: <FlowAvatar agentId={agent.id} groupId={context.groupId} />,
                key: agent.id,
                label: getName(agent.id),
                onClick: () =>
                  void say(
                    t('flow.say.replace', { name: getName(agent.id), names, number, title }),
                  ),
              }))}
            >
              <Button icon={ArrowRightLeftIcon} variant={'secondary'}>
                {t('flow.action.replace')}
              </Button>
            </DropdownMenu>
          )}
          {next && (
            <Button
              icon={SkipForwardIcon}
              variant={'secondary'}
              onClick={() =>
                void say(t('flow.say.skip', { number: number + 1, title: next.step.title }))
              }
            >
              {t('flow.action.skip')}
            </Button>
          )}
        </>
      );
    }
    case 'rejected':
    case 'unclear': {
      return (
        <>
          <Button
            icon={RotateCwIcon}
            variant={'primary'}
            onClick={() => void say(t('flow.say.redo', { number, title }))}
          >
            {t('flow.action.redo')}
          </Button>
          <Button
            icon={CheckIcon}
            variant={'secondary'}
            onClick={() => void say(t('flow.say.accept', { number, title }))}
          >
            {t('flow.action.accept')}
          </Button>
        </>
      );
    }
    case 'cost':
    case 'duration': {
      return (
        <Button icon={PlayIcon} variant={'primary'} onClick={() => void say(t('flow.say.goOn'))}>
          {t('flow.action.goOn')}
        </Button>
      );
    }
    case 'stepByStep': {
      return (
        <>
          {next && (
            <Button
              icon={PlayIcon}
              variant={'primary'}
              onClick={() =>
                void say(t('flow.say.next', { number: number + 1, title: next.step.title }))
              }
            >
              {t('flow.action.next')}
            </Button>
          )}
          <Button icon={Undo2Icon} variant={'secondary'} onClick={askForChange}>
            {t('flow.action.change')}
          </Button>
        </>
      );
    }
  }
});

HoldActions.displayName = 'FlowHoldActions';

/** Buttons under the leader's last message while the run waits for the user. */
const RunActions = memo(() => {
  const context = useConversationStore((s) => s.context);
  const { latest } = useFlowRuns(context);

  if (latest?.status !== 'waiting' || !latest.hold) return null;

  return (
    <Flexbox horizontal data-testid={'flow-actions'} gap={8} paddingBlock={4} wrap={'wrap'}>
      <HoldActions context={context} hold={latest.hold} run={latest} />
    </Flexbox>
  );
});

RunActions.displayName = 'FlowRunActions';

export default RunActions;
