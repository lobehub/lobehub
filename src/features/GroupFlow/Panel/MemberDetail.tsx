import {
  type FlowExecution,
  type FlowMemberResult,
  type FlowRun,
  type FlowStepRun,
  stripVerdict,
} from '@lobechat/builtin-tool-group-management';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import type {
  ChatToolPayloadWithResult,
  ConversationContext,
  UIChatMessage,
} from '@lobechat/types';
import { safeParseJSON } from '@lobechat/utils';
import { Button, Center, Flexbox, Icon, Markdown, Spin, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  FileTextIcon,
  MessagesSquareIcon,
  RotateCwIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { extractToolKeyword } from '@/features/Conversation/Messages/AssistantGroup/Tool/Inspector/extractToolKeyword';
import { getToolDisplayName } from '@/features/Conversation/Messages/AssistantGroup/toolDisplayNames';
import { useClientDataSWR } from '@/libs/swr';
import { aiAgentService } from '@/services/aiAgent';
import { messageService } from '@/services/message';
import { useChatStore } from '@/store/chat';

import Clamp from '../Clamp';
import { successorOf } from '../crew';
import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import { formatClock, formatSpend, readFailure } from '../format';
import { FlowStateIcon, memberStateOf } from '../StepStatusIcon';
import { useGroupPanelStore } from '../store';
import { useFlowMember } from '../useFlowMember';
import { useFlowTalk } from '../useFlowTalk';
import Section from './Section';

const styles = stylex.create({
  note: {
    padding: '12px',
    borderRadius: '8px',
    fontSize: '13px',
    lineHeight: 1.6,
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  root: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  stepIcon: { flex: 'none', width: '16px', height: '16px' },
  warning: { backgroundColor: cssVar.colorWarningBg },
});

interface ToolStep {
  id: string;
  label: string;
  status: 'done' | 'error' | 'running' | 'waiting';
}

/** What a member did, one line per tool it used. */
const toToolSteps = (messages: UIChatMessage[], isWorking: boolean): ToolStep[] => {
  const results = new Map(
    messages.filter((item) => item.role === 'tool').map((item) => [item.tool_call_id, item]),
  );
  return messages.flatMap((message) =>
    (message.tools ?? []).map((tool) => {
      const result = results.get(tool.id);
      // Grouped messages carry the result on the call instead of in a row of its own.
      const own = (tool as ChatToolPayloadWithResult).result;
      const error = result?.pluginError ?? own?.error;
      const isWaiting = isWorking && tool.intervention?.status === 'pending';
      const isRunning = isWorking && !isWaiting && !error && !result?.content && !own?.content;
      const args = safeParseJSON<Record<string, unknown>>(tool.arguments);
      return {
        id: tool.id,
        label: [
          getToolDisplayName(tool.apiName, {
            identifier: tool.identifier,
            isRunning: isRunning || isWaiting,
          }),
          extractToolKeyword(args),
        ]
          .filter(Boolean)
          .join(' · '),
        status: error ? 'error' : isWaiting ? 'waiting' : isRunning ? 'running' : 'done',
      } as const;
    }),
  );
};

const MEMBER_STATE_TEXT = {
  completed: 'done',
  error: 'failed',
  rejected: 'sentBack',
  skipped: 'stopped',
  stopped: 'stopped',
  waiting: 'awaitsApproval',
} as const;

interface MemberDetailProps {
  context: ConversationContext;
  execution: FlowExecution;
  item: FlowStepRun;
  member: FlowMemberResult;
  now: number;
  number: number;
  run: FlowRun;
}

/** Everything about one member's part of a step: its orders, what it did, what came out. */
const MemberDetail = memo<MemberDetailProps>(
  ({ context, execution, item, member, now, number, run }) => {
    const { t } = useTranslation('agentGroup');
    const getName = useFlowPersonName(context.groupId);
    const isRunning = run.status === 'running';
    const isWorking = isRunning && member.status === 'pending';
    const live = useFlowMember(context, member, { active: isRunning, now });
    const openOutput = useGroupPanelStore((s) => s.openOutput);
    const openThreadInPortal = useChatStore((s) => s.openThreadInPortal);
    const { say } = useFlowTalk(context);
    const [stopping, setStopping] = useState(false);
    const { step } = item;
    const isAgents = step.type === 'agents';

    // While it works the poll brings its messages; afterwards they are read once.
    const { data: settled } = useClientDataSWR(
      isAgents && !isWorking && live.threadId
        ? ['groupFlow/memberThread', live.threadId, member.status]
        : null,
      () =>
        messageService.getMessages({
          agentId: member.agentId,
          groupId: context.groupId,
          threadId: live.threadId,
          topicId: context.topicId ?? undefined,
        }),
      { revalidateOnFocus: false },
    );
    const messages = (isWorking ? live.messages : settled) ?? [];
    const toolSteps = toToolSteps(
      messages.flatMap((message) => [
        message,
        ...((message.children as UIChatMessage[] | undefined) ?? []),
      ]),
      isWorking,
    );

    // The step was done again because a later one did not let it pass.
    const before = run.executions[run.executions.indexOf(execution) - 1];
    const sentBackBy = execution.attempt > 1 && before?.verdict === 'fail' ? before : undefined;

    const stopMember = async () => {
      if (!live.threadId) return;
      setStopping(true);
      try {
        await aiAgentService.interruptTask({ threadId: live.threadId });
      } catch {
        toast.error(t('timeline.stopFailed'));
        setStopping(false);
      }
    };

    const state = memberStateOf(member, { isWorking, sentBack: execution.verdict === 'fail' });
    const successor =
      member.status === 'error' ? successorOf(run, execution, member.agentId) : undefined;

    return (
      <Flexbox
        data-testid={'flow-member-detail'}
        gap={14}
        padding={16}
        {...stylex.props(styles.root)}
      >
        <Flexbox horizontal align={'center'} gap={8}>
          <FlowAvatar
            agentId={isAgents ? member.agentId : context.agentId}
            animated={isWorking}
            groupId={context.groupId}
            size={24}
          />
          <Text ellipsis weight={500}>
            {getName(isAgents ? member.agentId : context.agentId)}
          </Text>
          <Flexbox
            horizontal
            align={'center'}
            data-testid={'flow-member-state'}
            flex={'none'}
            gap={4}
          >
            <FlowStateIcon state={state} />
            <Text fontSize={12} type={'secondary'}>
              {state === 'running'
                ? t('flow.run.running')
                : t(`flow.member.${MEMBER_STATE_TEXT[state]}`)}
            </Text>
          </Flexbox>
          <Flexbox flex={1} />
          <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
            {[
              t('flow.step.number', { number }),
              item.attempts > 1 && t('flow.step.attempt', { count: execution.attempt }),
              formatClock(live.duration),
              formatSpend(live.cost),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </Flexbox>

        {sentBackBy && (
          <Section title={t('timeline.whyAgain')}>
            <div {...stylex.props(styles.note, styles.warning)}>
              <Clamp maxHeight={176}>
                {sentBackBy.members.map((reviewer) => stripVerdict(reviewer.content)).join('\n\n')}
              </Clamp>
            </div>
          </Section>
        )}

        {toolSteps.length > 0 && (
          <Flexbox gap={6}>
            {toolSteps.map((toolStep) => (
              <Flexbox horizontal align={'center'} gap={8} key={toolStep.id}>
                <Center {...stylex.props(styles.stepIcon)}>
                  {toolStep.status === 'running' ? (
                    <Spin size={'small'} />
                  ) : toolStep.status === 'waiting' ? (
                    <FlowStateIcon state={'waiting'} />
                  ) : (
                    <Icon
                      color={toolStep.status === 'error' ? cssVar.colorError : cssVar.colorSuccess}
                      icon={toolStep.status === 'error' ? XIcon : CheckIcon}
                      size={ICON_SIZE.sm}
                    />
                  )}
                </Center>
                <Text
                  ellipsis
                  fontSize={13}
                  type={toolStep.status === 'error' ? 'danger' : undefined}
                >
                  {toolStep.label}
                </Text>
              </Flexbox>
            ))}
          </Flexbox>
        )}

        {isWorking && !member.awaitsApproval && (
          <div {...stylex.props(styles.note)}>{live.activity}</div>
        )}

        {(step.instruction || execution.note) && (
          <Section title={t('timeline.orders')}>
            <div {...stylex.props(styles.note)}>
              <Clamp maxHeight={132}>
                {[step.instruction, execution.note].filter(Boolean).join('\n\n')}
              </Clamp>
            </div>
          </Section>
        )}

        {member.status === 'error' && readFailure(member.content) && (
          <Section title={t('timeline.problem')}>
            <Text type={'danger'}>{readFailure(member.content)}</Text>
            {successor && (
              <Flexbox horizontal align={'center'} gap={6}>
                <FlowAvatar agentId={successor} groupId={context.groupId} size={18} />
                <Text fontSize={12} type={'secondary'}>
                  {t('timeline.takenOver', { name: getName(successor) })}
                </Text>
              </Flexbox>
            )}
          </Section>
        )}
        {member.status === 'completed' && member.content.trim() && (
          <Section title={t('timeline.result')}>
            <Clamp maxHeight={176}>
              <Markdown fontSize={13} variant={'chat'}>
                {stripVerdict(member.content)}
              </Markdown>
            </Clamp>
          </Section>
        )}

        <Flexbox horizontal gap={8} wrap={'wrap'}>
          {member.status === 'completed' && (
            <Button
              icon={FileTextIcon}
              size={'small'}
              variant={'secondary'}
              onClick={() => openOutput(member.messageId)}
            >
              {t('flow.run.readAll')}
            </Button>
          )}
          {isAgents && live.threadId && (
            <Button
              icon={MessagesSquareIcon}
              size={'small'}
              variant={'secondary'}
              onClick={() => openThreadInPortal(live.threadId!, member.messageId)}
            >
              {t('timeline.fullRecord')}
            </Button>
          )}
          {isWorking && isAgents && (
            <Button
              disabled={!live.threadId}
              icon={SquareIcon}
              loading={stopping}
              size={'small'}
              variant={'secondary'}
              onClick={() => void stopMember()}
            >
              {t('timeline.stopMember')}
            </Button>
          )}
          {!isRunning && step.type !== 'confirm' && (
            <Button
              icon={RotateCwIcon}
              size={'small'}
              variant={'secondary'}
              onClick={() => void say(t('flow.say.rerunFrom', { number, title: step.title }))}
            >
              {t('flow.action.rerunFrom')}
            </Button>
          )}
        </Flexbox>
      </Flexbox>
    );
  },
);

MemberDetail.displayName = 'FlowMemberDetail';

export default MemberDetail;
