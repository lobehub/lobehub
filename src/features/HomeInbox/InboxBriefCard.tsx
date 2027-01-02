import { INBOX_SESSION_ID } from '@lobechat/const';
import { agentDisplayName } from '@lobechat/types';
import { Block, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Target } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { DEFAULT_INBOX_AVATAR } from '@/const/meta';
import { openGateReportModal } from '@/features/Acceptance/Viewer/Gate';
import { taskDetailPath } from '@/features/AgentTasks/shared/taskDetailPath';
import BriefCardActions from '@/features/DailyBrief/BriefCardActions';
import BriefCardArtifacts from '@/features/DailyBrief/BriefCardArtifacts';
import BriefCardDecision from '@/features/DailyBrief/BriefCardDecision';
import BriefCardSummary from '@/features/DailyBrief/BriefCardSummary';
import BriefPriorityIcon from '@/features/DailyBrief/BriefPriorityIcon';
import SelfReviewBriefDetails from '@/features/DailyBrief/SelfReviewBriefDetails';
import { briefCardMarker, styles as briefStyles } from '@/features/DailyBrief/style';
import { type BriefItem } from '@/features/DailyBrief/types';
import { useSelfReviewBriefView } from '@/features/DailyBrief/useSelfReviewBriefView';
import { homeType } from '@/features/Home/components/homeType';
import Time from '@/features/Home/components/Time';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDensity } from '@/styles/density';

import StatusGlyph from './StatusGlyph';

const styles = stylex.create({
  meta: {
    cursor: 'pointer',
  },
  taskName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  taskRef: {
    flex: 'none',
    fontFamily: cssVar.fontFamilyCode,
  },
});

interface InboxBriefCardProps {
  /** Rendered inside a rail card, which already draws the shell. */
  bare?: boolean;
  brief: BriefItem;
}

/**
 * One row of "Needs you". The meta line (what state, which task, when) sits on
 * top spanning the full width; the agent avatar sits next to the *content* it
 * produced, not next to the metadata.
 */
const InboxBriefCard = memo<InboxBriefCardProps>(({ bare, brief }) => {
  const { t } = useTranslation('common');
  const { compact } = useDensity();
  const navigate = useWorkspaceAwareNavigate();

  const agent = brief.agent;
  const isInbox = agent?.id === INBOX_SESSION_ID;
  const agentName = agent
    ? agentDisplayName(agent, isInbox ? t('inbox.title', { ns: 'chat' }) : t('defaultSession'))
    : undefined;
  // A nightly self-review proposal describes itself from its frozen actions, so
  // the card says what would change instead of "a suggestion needs review".
  const selfReview = useSelfReviewBriefView(brief.metadata);
  const canNavigate = Boolean(brief.taskId);

  // Error briefs carry their title + human, localized summary from the server
  // (taskLifecycle / verify / watchdog / agent-signal each own their copy), so
  // the card renders them verbatim — no client-side title override or string
  // munging. `isError` only drives the severity glyph below.
  const isError = brief.type === 'error';

  const hasTaskMeta = Boolean(brief.taskStatus || brief.taskIdentifier || brief.taskName);
  // A goal brief has no task of its own; the goal it speaks for takes the
  // meta row, and a click there lands on the goal.
  const goal = brief.metadata?.goal;
  // A decision brief's own advice, evidence and draft, laid out under its summary.
  const decision = brief.type === 'decision' ? brief.metadata?.decision : undefined;
  const openGoal = () => {
    if (!goal) return;
    navigate(
      brief.agentId ? `/agent/${brief.agentId}/goal/${goal.goalId}` : `/goal/${goal.goalId}`,
    );
  };

  const openTask = () => {
    if (!brief.taskId) return;
    navigate(
      taskDetailPath(
        brief.taskIdentifier ?? brief.taskId,
        brief.agentId ?? undefined,
        brief.taskName,
      ),
    );
  };

  const content = (
    <>
      {/* A brief raised outside a task has no status / ref / name to show, which
          left the meta row as an empty band with a lone timestamp. Drop the row
          entirely in that case and let the title line carry the time. */}
      {!hasTaskMeta && goal && (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.meta).className}
          gap={7}
          style={{ fontSize: 12 }}
          onClick={openGoal}
        >
          <Icon color={cssVar.colorTextTertiary} icon={Target} />
          <span {...stylex.props(homeType.meta, styles.taskName)}>{goal.goalTitle}</span>
          <Flexbox flex={1} />
          <Time date={brief.createdAt} />
        </Flexbox>
      )}
      {hasTaskMeta && (
        <Flexbox
          horizontal
          align={'center'}
          className={canNavigate ? stylex.props(styles.meta).className : undefined}
          gap={7}
          onClick={canNavigate ? openTask : undefined}
        >
          {/* On error the task glyph would render its paused/scheduled state
              (the neutral "waiting for human" hand), which reads as pending, not
              failed. Show the topic-failed alert (red TriangleAlert) so the row
              reads as an error at a glance — the one true failure glyph, no extra
              icon on the headline. */}
          {isError ? (
            <StatusGlyph status={'failed'} variant={'topic'} />
          ) : (
            brief.taskStatus && <StatusGlyph status={brief.taskStatus} variant={'task'} />
          )}
          {brief.taskIdentifier && (
            <span {...stylex.props(homeType.meta, styles.taskRef)}>{brief.taskIdentifier}</span>
          )}
          {brief.taskName && (
            <span {...stylex.props(homeType.meta, styles.taskName)}>{brief.taskName}</span>
          )}
          <Flexbox flex={1} />
          <Time date={brief.createdAt} />
        </Flexbox>
      )}

      <Flexbox horizontal align={'flex-start'} gap={10}>
        {agent && (
          <AgentAvatar
            agentId={agent.id}
            avatar={isInbox ? agent.avatar || DEFAULT_INBOX_AVATAR : agent.avatar}
            background={agent.backgroundColor || cssVar.colorBgContainer}
            shape={'circle'}
            size={compact ? 24 : 28}
            style={{ flex: 'none' }}
            title={agentName}
          />
        )}
        <Flexbox flex={1} gap={6} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8}>
            {/* Priority sits in one place on every card — right before the title — so
                a scan down the queue reads levels in a single column. */}
            <BriefPriorityIcon priority={brief.priority} />
            <Text
              ellipsis
              className={stylex.props(homeType.itemTitle).className}
              style={{ flex: 1, minWidth: 0 }}
            >
              {selfReview?.title ?? brief.title}
            </Text>
            {!hasTaskMeta && !goal && <Time date={brief.createdAt} />}
          </Flexbox>
          {selfReview ? (
            <SelfReviewBriefDetails
              agentName={agentName}
              content={selfReview.content}
              details={selfReview.details}
            />
          ) : (
            <BriefCardSummary summary={brief.summary} />
          )}
          {brief.type === 'decision' && (
            <BriefCardDecision actions={brief.actions} decision={brief.metadata?.decision} />
          )}
          <BriefCardArtifacts
            agentId={brief.agentId ?? brief.agent?.id}
            artifacts={brief.artifacts}
          />
        </Flexbox>
      </Flexbox>

      <BriefCardActions
        actions={brief.actions}
        agentId={brief.agentId ?? brief.agent?.id}
        briefId={brief.id}
        briefType={brief.type}
        labelsLocalized={!!goal}
        recommendedActionKey={goal?.recommendedAction ?? decision?.recommendedAction}
        resolvedAction={brief.resolvedAction}
        taskId={brief.taskId}
        taskIdentifier={brief.taskIdentifier}
        taskStatus={brief.taskStatus}
        topicId={brief.topicId}
        topicTitle={brief.taskName}
        trailingAction={
          // A held batch release is decided in its report, opened right here.
          goal?.reviewAcceptanceId && (
            <Button
              variant={'primary'}
              onClick={() => openGateReportModal({ acceptanceId: goal.reviewAcceptanceId! })}
            >
              {t('goalProcess.gate.openReview', { ns: 'chat' })}
            </Button>
          )
        }
      />
    </>
  );

  if (bare) return <Flexbox gap={10}>{content}</Flexbox>;

  return (
    <Block
      className={stylex.props(briefStyles.card, briefCardMarker).className}
      gap={10}
      padding={12}
      style={{ borderRadius: cssVar.borderRadiusLG }}
      variant={'outlined'}
    >
      {content}
    </Block>
  );
});

export default InboxBriefCard;
