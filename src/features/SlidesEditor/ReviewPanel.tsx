import type { SlideChange, SlidesProposal } from '@lobechat/types';
import { Block, Button, Empty, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowRightIcon, SparklesIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AssigneeAvatar from '@/features/AgentTasks/features/AssigneeAvatar';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useActivityTime } from '@/hooks/useActivityTime';

import type { DeckReview, ReviewState } from './useDeckReview';

const VISIBLE_CHANGES = 5;

const styles = stylex.create({
  before: { color: cssVar.colorTextTertiary, textDecorationLine: 'line-through' },
  card: { cursor: 'pointer' },
  selected: { borderColor: cssVar.colorPrimary },
  value: {
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
  },
});

const ChangeRow = ({ change }: { change: SlideChange }) => {
  const { t } = useTranslation('slides');

  return (
    <Flexbox gap={2}>
      <Text fontSize={12} type={'secondary'}>
        {[
          change.slide !== null && t('changes.slide', { number: change.slide }),
          change.slide === null && change.kind !== 'addSlide' && t('changes.newSlide'),
          t(`changes.${change.kind}`),
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      {(change.target || change.before || change.after) && (
        <Flexbox horizontal align={'baseline'} gap={6} wrap={'wrap'}>
          {change.target && <span {...stylex.props(styles.value)}>{change.target}</span>}
          {change.before && (
            <span {...stylex.props(styles.value, styles.before)}>{change.before}</span>
          )}
          {(change.target || change.before) && change.after && <Icon icon={ArrowRightIcon} />}
          {change.after && <span {...stylex.props(styles.value)}>{change.after}</span>}
        </Flexbox>
      )}
    </Flexbox>
  );
};

interface ProposalCardProps {
  proposal: SlidesProposal;
  review: DeckReview;
  state?: ReviewState;
}

const ProposalCard = ({ proposal, review, state }: ProposalCardProps) => {
  const { t } = useTranslation('slides');
  const agent = useAgentDisplayMeta(proposal.agentId);
  const createdAt = useActivityTime(proposal.createdAt);
  const [expanded, setExpanded] = useState(false);
  const selected = review.selectedId === proposal.id;
  const stale = state === 'stale';
  // What it would change now, after the user's own edits.
  const changes = review.changes[proposal.id] ?? proposal.changes;
  const hidden = expanded ? 0 : Math.max(0, changes.length - VISIBLE_CHANGES);
  const toggle = () => void review.select(selected ? undefined : proposal.id);

  return (
    <Block
      className={stylex.props(!stale && styles.card, selected && styles.selected).className}
      gap={12}
      padding={12}
      variant={'outlined'}
      onClick={stale ? undefined : toggle}
    >
      <Flexbox horizontal align={'center'} gap={8}>
        <AssigneeAvatar agentId={proposal.agentId} size={20} />
        <Text ellipsis fontSize={12} style={{ flex: 1 }} type={'secondary'}>
          {agent?.title ?? t('review.agent')}
        </Text>
        <Text fontSize={12} type={'secondary'}>
          {createdAt.text}
        </Text>
      </Flexbox>
      <Text weight={500}>{proposal.summary}</Text>
      <Flexbox gap={8}>
        {changes.slice(0, expanded ? undefined : VISIBLE_CHANGES).map((change, index) => (
          <ChangeRow change={change} key={index} />
        ))}
        {hidden > 0 && (
          <Button
            size={'small'}
            style={{ alignSelf: 'flex-start' }}
            type={'text'}
            onClick={(event) => {
              event.stopPropagation();
              setExpanded(true);
            }}
          >
            {t('changes.more', { count: hidden })}
          </Button>
        )}
      </Flexbox>
      {stale && (
        <Text fontSize={12} type={'warning'}>
          {t('review.stale')}
        </Text>
      )}
      <Flexbox horizontal gap={8} onClick={(event) => event.stopPropagation()}>
        {!stale && (
          <Button
            disabled={review.busy || state !== 'ready'}
            size={'small'}
            type={'primary'}
            onClick={() => void review.accept([proposal.id])}
          >
            {t('review.accept')}
          </Button>
        )}
        <Button
          disabled={review.busy}
          size={'small'}
          onClick={() => void review.reject(proposal.id)}
        >
          {t(stale ? 'review.dismiss' : 'review.reject')}
        </Button>
      </Flexbox>
    </Block>
  );
};

const ReviewPanel = ({ review }: { review: DeckReview }) => {
  const { t } = useTranslation('slides');
  const { proposals, states } = review;
  const ready = proposals.filter(({ id }) => states[id] === 'ready');

  if (proposals.length === 0) {
    return (
      <Empty
        description={t('review.empty.desc')}
        icon={SparklesIcon}
        title={t('review.empty.title')}
      />
    );
  }

  return (
    <Flexbox gap={8}>
      {proposals.map((proposal) => (
        <ProposalCard
          key={proposal.id}
          proposal={proposal}
          review={review}
          state={states[proposal.id]}
        />
      ))}
      {ready.length > 1 && (
        <Button
          block
          disabled={review.busy}
          onClick={() => void review.accept(ready.map(({ id }) => id))}
        >
          {t('review.acceptAll')}
        </Button>
      )}
    </Flexbox>
  );
};

export default ReviewPanel;
