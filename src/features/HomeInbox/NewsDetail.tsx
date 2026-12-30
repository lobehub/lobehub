import { lazy, memo, Suspense } from 'react';

import BriefCardArtifacts from '@/features/DailyBrief/BriefCardArtifacts';
import SelfReviewBriefDetails from '@/features/DailyBrief/SelfReviewBriefDetails';
import { type BriefItem } from '@/features/DailyBrief/types';
import { useSelfReviewBriefView } from '@/features/DailyBrief/useSelfReviewBriefView';

import NewsChatActions from './NewsChatActions';

const Markdown = lazy(() => import('@lobehub/ui/es/Markdown/index'));

/** What an opened news brief says, what it produced, and the way back to its conversation. */
const NewsDetail = memo<{ brief: BriefItem }>(({ brief }) => {
  const selfReview = useSelfReviewBriefView(brief.metadata);

  // Only a run-owned brief (it names both an agent and a topic) has a thread to
  // go back to: "View chat" reopens the conversation the agent worked in, and
  // "Continue chat" opens the same thread with the reply composer hot. A brief
  // without a topic stays a pure information row.
  const agentId = brief.agentId ?? brief.agent?.id;
  const topicId = brief.topicId;

  return (
    <>
      {selfReview ? (
        <SelfReviewBriefDetails content={selfReview.content} details={selfReview.details} />
      ) : (
        brief.summary && (
          <Suspense fallback={null}>
            <Markdown style={{ overflow: 'unset' }} variant={'chat'}>
              {brief.summary}
            </Markdown>
          </Suspense>
        )
      )}
      <BriefCardArtifacts agentId={agentId} artifacts={brief.artifacts} />
      {agentId && topicId && (
        <NewsChatActions
          agentId={agentId}
          taskId={brief.taskId}
          title={brief.taskName ?? brief.title}
          topicId={topicId}
        />
      )}
    </>
  );
});

NewsDetail.displayName = 'NewsDetail';

export default NewsDetail;
