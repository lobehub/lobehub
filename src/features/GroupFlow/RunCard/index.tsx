'use client';

import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ConversationContext } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronUpIcon, SquareIcon, WorkflowIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useConversationStore } from '@/features/Conversation/store';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { crewOf, replacedBy } from '../crew';
import { FlowAvatars } from '../FlowAvatar';
import { formatClock, formatSpend } from '../format';
import { RunStatus } from '../runStatus';
import { useGroupPanelStore } from '../store';
import { turnStartOf, useFlowRuns, useNow } from '../useFlowRuns';
import { useFlowTalk } from '../useFlowTalk';
import Deliveries from './Deliveries';
import StepRow from './StepRow';

const HEAD_HEIGHT = 44;
const STEP_HEIGHT = 38;

const styles = stylex.create({
  body: { padding: '4px' },
  head: { minHeight: '44px', paddingInline: '12px' },
  headOpen: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  metric: {
    flex: 'none',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  // The row under the card names the same members, a phone has no room for both.
  people: { display: { 'default': 'inline-flex', '@media (max-width: 575px)': 'none' } },
  root: {
    overflow: 'hidden',
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '10px',
    backgroundColor: cssVar.colorBgContainer,
  },
  title: { cursor: 'pointer', minWidth: 0 },
});

const Summary = memo<{ run: FlowRun }>(({ run }) => {
  const { t } = useTranslation('agentGroup');
  const sentBack = run.steps.reduce((sum, item) => sum + item.rejections, 0);
  const again = run.executions.filter((execution) => execution.retry);
  const handedOn = again.filter((execution) =>
    execution.agentIds.some((id) => replacedBy(run, execution, id).length > 0),
  ).length;
  const retried = again.length - handedOn;

  return (
    <span {...stylex.props(styles.metric)}>
      {[
        formatClock(run.duration),
        formatSpend(run.cost),
        sentBack > 0 && t('flow.step.rejections', { count: sentBack }),
        handedOn > 0 && t('flow.step.handedOn', { count: handedOn }),
        retried > 0 && t('flow.step.retried', { count: retried }),
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
});

Summary.displayName = 'FlowRunSummary';

interface RunCardBodyProps {
  context: ConversationContext;
  /** An earlier turn of a run that went on further down. */
  isPast: boolean;
  run: FlowRun;
}

const RunCardBody = memo<RunCardBodyProps>(({ context, isPast, run }) => {
  const { t } = useTranslation('agentGroup');
  const title = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(context.groupId ?? '')(s)?.title,
  );
  const openTab = useGroupPanelStore((s) => s.openTab);
  const { stop } = useFlowTalk(context);
  const isRunning = run.status === 'running';
  const now = useNow(isRunning);
  const isOver = run.status === 'completed';

  // A run that is over, or went on in a later answer, takes one line until asked.
  const [toggled, setToggled] = useState<boolean>();
  const open = toggled ?? (!isOver && !isPast);
  const people = [
    ...new Set(run.steps.flatMap((item) => (item.executions.length ? crewOf(item) : []))),
  ];
  const canCollapse = isOver || isPast;

  return (
    <Flexbox data-status={run.status} data-testid={'flow-run-card'} gap={10}>
      <Flexbox {...stylex.props(styles.root)}>
        <Flexbox
          horizontal
          align={'center'}
          gap={10}
          {...stylex.props(styles.head, open && styles.headOpen)}
        >
          <Icon icon={WorkflowIcon} size={ICON_SIZE.md} />
          <Text
            ellipsis
            weight={500}
            onClick={() => openTab('timeline')}
            {...stylex.props(styles.title)}
          >
            {isOver
              ? run.onlyStepId
                ? t('flow.run.trialDone', { title: run.steps[0]?.step.title })
                : t('flow.run.allDone', { count: run.steps.length })
              : run.onlyStepId
                ? t('flow.run.trial', { title: run.steps[0]?.step.title })
                : t('flow.run.title', { name: title || t('flow.run.untitled') })}
          </Text>
          {isPast ? (
            <span {...stylex.props(styles.metric)}>{t('flow.run.continued')}</span>
          ) : (
            <>
              {!isOver && <RunStatus run={run} />}
              <Summary run={run} />
            </>
          )}
          <Flexbox flex={1} />
          {isOver && !open && (
            <span {...stylex.props(styles.people)}>
              <FlowAvatars agentIds={people} groupId={context.groupId} size={18} />
            </span>
          )}
          {isRunning && !isPast && (
            <Button icon={SquareIcon} size={'small'} variant={'ghost'} onClick={stop}>
              {t('flow.run.stop')}
            </Button>
          )}
          {canCollapse && (
            <ActionIcon
              icon={open ? ChevronUpIcon : ChevronDownIcon}
              size={'small'}
              title={open ? t('flow.run.collapse') : t('flow.run.expand')}
              onClick={() => setToggled(!open)}
            />
          )}
        </Flexbox>
        {open && (
          <Flexbox {...stylex.props(styles.body)}>
            {run.steps.map((item, index) => (
              <StepRow
                context={context}
                expanded={isOver && item.attempts > 1}
                isCurrent={index === run.currentIndex}
                isLast={index === run.steps.length - 1}
                item={item}
                key={item.step.id}
                now={now}
                number={index + 1}
                run={run}
              />
            ))}
          </Flexbox>
        )}
      </Flexbox>
      {(isOver || run.hold === 'confirm' || run.hold === 'stepByStep') && !isPast && (
        <Deliveries groupId={context.groupId} run={run} />
      )}
    </Flexbox>
  );
});

RunCardBody.displayName = 'FlowRunCardBody';

/**
 * A run of the flow in the conversation. The leader calls a tool for every
 * step; they all belong to one card, drawn at the first call of each answer.
 */
const RunCard = memo<{ messageId: string }>(({ messageId }) => {
  const { ready } = useTranslation('agentGroup');
  const context = useConversationStore((s) => s.context);
  const { runs } = useFlowRuns(context);
  const run = runs.find((item) => item.messageIds.includes(messageId));
  const key = messageMapKey(context);

  const place = useChatStore((s) => {
    if (!run) return undefined;
    const messages = s.dbMessagesMap[key] ?? [];
    const turn = turnStartOf(messages, messageId);
    const first = run.messageIds.find((id) => turnStartOf(messages, id) === turn);
    if (first !== messageId) return undefined;
    return turnStartOf(messages, run.messageIds.at(-1)!) === turn ? 'latest' : 'past';
  });

  if (!run || !place) return null;
  // Texts of a page opened on this topic can come after its messages.
  if (!ready)
    return (
      <Skeleton
        height={HEAD_HEIGHT + (run.status === 'completed' ? 0 : run.steps.length * STEP_HEIGHT)}
      />
    );

  return <RunCardBody context={context} isPast={place === 'past'} run={run} />;
});

RunCard.displayName = 'FlowRunCard';

export default RunCard;
