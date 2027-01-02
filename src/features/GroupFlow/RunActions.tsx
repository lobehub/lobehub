'use client';

import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import type { ConversationContext, GroupFlowHoldReason } from '@lobechat/types';
import { Button, DropdownMenu, Flexbox, Text, toast } from '@lobehub/ui';
import {
  ArrowRightLeftIcon,
  CheckIcon,
  FastForwardIcon,
  PlayIcon,
  RotateCwIcon,
  SkipForwardIcon,
  Undo2Icon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useFollowCompressingRow } from '@/features/Conversation/Messages/CompressedGroup/useFollowCompressingRow';
import { useConversationStore, useConversationStoreApi } from '@/features/Conversation/store';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import FlowAvatar, { useFlowPersonName } from './FlowAvatar';
import { useFlowRuns } from './useFlowRuns';
import { useFlowTalk } from './useFlowTalk';

interface HoldActionsProps {
  context: ConversationContext;
  hold: GroupFlowHoldReason;
  run: FlowRun;
}

/** The step whose work the user is looking at: never the question itself, nor a check of the work. */
const findWorkIndex = ({ currentIndex, steps }: FlowRun): number => {
  if (steps[currentIndex].step.type !== 'confirm') return currentIndex;
  const before = Math.max(0, currentIndex - 1);
  const backTo = steps[before].step.onFail?.backTo;
  const index = steps.findIndex((item) => item.step.id === backTo);
  return index < 0 ? before : index;
};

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
  const updateGroupFlow = useAgentGroupStore((s) => s.updateGroupFlow);
  const flow = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(context.groupId ?? '')(s)?.config?.flow,
  );

  /** Not only this once: the run goes through from here, and so do the ones after it. */
  const stopConfirmingEach = async () => {
    try {
      await updateGroupFlow(context.groupId!, { flow: { ...flow!, stepByStep: false } });
    } catch {
      toast.error(t('flow.edit.failed'));
      return;
    }
    await say(t('flow.say.runThrough'));
  };

  /** Say what is wrong in your own words; the chip keeps the step. */
  const askForChange = () => {
    const index = findWorkIndex(run);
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
      const failed = current.members.filter((member) => member.status !== 'completed');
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
          {next && flow?.stepByStep && (
            <Button
              icon={FastForwardIcon}
              variant={'secondary'}
              onClick={() => void stopConfirmingEach()}
            >
              {t('flow.action.runThrough')}
            </Button>
          )}
        </>
      );
    }
  }
});

HoldActions.displayName = 'FlowHoldActions';

/** Pick a stopped run up where it was left. */
const ResumeAction = memo<Omit<HoldActionsProps, 'hold'>>(({ context, run }) => {
  const { t } = useTranslation('agentGroup');
  const { say } = useFlowTalk(context);

  const isDone = run.steps[run.currentIndex]?.status === 'completed';
  const index = isDone ? run.currentIndex + 1 : run.currentIndex;
  const step = run.steps[index]?.step;
  if (!step) return null;

  return (
    <Button
      icon={PlayIcon}
      variant={'primary'}
      onClick={() => void say(t('flow.say.next', { number: index + 1, title: step.title }))}
    >
      {t('flow.action.goOn')}
    </Button>
  );
});

ResumeAction.displayName = 'FlowResumeAction';

/** Buttons under the leader's last message while the run waits for the user. */
const RunActions = memo(() => {
  const { ready, t } = useTranslation('agentGroup');
  const context = useConversationStore((s) => s.context);
  const { latest } = useFlowRuns(context);

  // The answer to the last question is on its way.
  const isBusy = useChatStore(operationSelectors.isInputLoadingByContext(context));

  // Once the user moved on to something else, a stopped run is history.
  const lastStartedAt = latest?.executions.at(-1)?.startedAt ?? 0;
  const movedOn = useChatStore((s) =>
    (s.dbMessagesMap[messageMapKey(context)] ?? []).some(
      (message) => message.role === 'user' && Number(new Date(message.createdAt)) > lastStartedAt,
    ),
  );

  const isVisible =
    ready && !isBusy && !!latest && (!!latest.hold || (latest.status === 'stopped' && !movedOn));
  // The buttons come up after the reply is done, under the fold for a reader at the bottom.
  useFollowCompressingRow(isVisible, useConversationStoreApi().getState);

  if (!isVisible) return null;

  return (
    <Flexbox data-testid={'flow-actions'} gap={6} paddingBlock={4}>
      {latest.hold === 'stepByStep' && (
        <Text fontSize={12} type={'secondary'}>
          {t('flow.stepByStep.why')}
        </Text>
      )}
      <Flexbox horizontal gap={8} wrap={'wrap'}>
        {latest.hold ? (
          <HoldActions context={context} hold={latest.hold} run={latest} />
        ) : (
          <ResumeAction context={context} run={latest} />
        )}
      </Flexbox>
    </Flexbox>
  );
});

RunActions.displayName = 'FlowRunActions';

export default RunActions;
