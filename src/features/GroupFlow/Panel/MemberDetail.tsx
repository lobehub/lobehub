import {
  type FlowExecution,
  type FlowMemberResult,
  type FlowRun,
  type FlowStepRun,
  stripVerdict,
} from '@lobechat/builtin-tool-group-management';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ConversationContext, UIChatMessage } from '@lobechat/types';
import { safeParseJSON } from '@lobechat/utils';
import { Button, Center, Flexbox, Icon, Markdown, Spin, Tag, Text, toast } from '@lobehub/ui';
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

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import { formatClock, formatSpend, readFailure } from '../format';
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
  result: { overflow: 'hidden', maxHeight: '160px' },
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
  status: 'done' | 'error' | 'running';
}

/** What a member did, one line per tool it used. */
const toToolSteps = (messages: UIChatMessage[], isWorking: boolean): ToolStep[] => {
  const results = new Map(
    messages.filter((item) => item.role === 'tool').map((item) => [item.tool_call_id, item]),
  );
  return messages.flatMap((message) =>
    (message.tools ?? []).map((tool) => {
      const result = results.get(tool.id);
      const isRunning = isWorking && !result?.content && !result?.pluginError;
      const args = safeParseJSON<Record<string, unknown>>(tool.arguments);
      return {
        id: tool.id,
        label: [
          getToolDisplayName(tool.apiName, { identifier: tool.identifier, isRunning }),
          extractToolKeyword(args),
        ]
          .filter(Boolean)
          .join(' · '),
        status: result?.pluginError ? 'error' : isRunning ? 'running' : 'done',
      } as const;
    }),
  );
};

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

    const status = isWorking
      ? ({ color: 'blue', text: t('flow.run.running') } as const)
      : member.status === 'error'
        ? ({ color: 'red', text: t('flow.member.failed') } as const)
        : execution.verdict === 'fail'
          ? ({ color: 'gold', text: t('flow.member.sentBack') } as const)
          : member.status === 'pending' || member.status === 'stopped'
            ? ({ color: undefined, text: t('flow.member.stopped') } as const)
            : ({ color: 'green', text: t('flow.member.done') } as const);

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
          <Tag color={status.color}>{status.text}</Tag>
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
              {sentBackBy.members.map((reviewer) => stripVerdict(reviewer.content)).join('\n\n')}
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

        {isWorking && <div {...stylex.props(styles.note)}>{live.activity}</div>}

        {(step.instruction || execution.note) && (
          <Section title={t('timeline.orders')}>
            <div {...stylex.props(styles.note)}>
              {[step.instruction, execution.note].filter(Boolean).join('\n\n')}
            </div>
          </Section>
        )}

        {member.status === 'error' && readFailure(member.content) && (
          <Section title={t('timeline.problem')}>
            <Text type={'danger'}>{readFailure(member.content)}</Text>
          </Section>
        )}
        {member.status === 'completed' && member.content.trim() && (
          <Section title={t('timeline.result')}>
            <div {...stylex.props(styles.result)}>
              <Markdown fontSize={13} variant={'chat'}>
                {stripVerdict(member.content)}
              </Markdown>
            </div>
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
