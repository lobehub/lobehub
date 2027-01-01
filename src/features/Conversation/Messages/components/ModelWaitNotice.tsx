import { textStyles } from '@lobehub/ui';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import type { ModelWaitNotice as Notice } from '@/store/chat/slices/operation/types';
import { shinyTextStyles } from '@/styles/loading';
import { sx } from '@/styles/sx';

import { useHasFollowUpBelow } from '../AssistantGroup/components/useTurnFollowUp';

const MINUTE = 60_000;

/** Whole minutes since `startedAt`, kept up to date. */
const useMinutesSince = (startedAt: number) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(1, Math.floor((now - startedAt) / MINUTE));
};

const NoticeText = memo<Pick<Notice, 'stage' | 'startedAt'>>(({ stage, startedAt }) => {
  const { t } = useTranslation('chat');
  const count = useMinutesSince(startedAt);
  return (
    <div role={'status'}>
      <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)}>
        {t(`operation.modelWait.${stage}`, { count })}
      </span>
    </div>
  );
});

interface NoticePosition {
  isLatestItem?: boolean;
  rowId: string;
}

// Subscribe to the queue only for a visible wait, not for every historical answer.
const WaitAtTail = ({ notice, rowId, isLatestItem }: NoticePosition & { notice: Notice }) => {
  if (useHasFollowUpBelow(rowId, isLatestItem)) return null;
  return <NoticeText key={notice.startedAt} stage={notice.stage} startedAt={notice.startedAt} />;
};

interface ModelWaitNoticeProps extends NoticePosition {
  /** The messages this place stands for. */
  ids: string[];
}

/**
 * The server says that the model keeps this answer waiting. Shown below whatever there is of it, and
 * takes the place of {@link ContentLoading}.
 */
const ModelWaitNotice = memo<ModelWaitNoticeProps>(({ ids, rowId, isLatestItem }) => {
  const notice = useChatStore(operationSelectors.getModelWaitByMessages(ids));
  return notice && <WaitAtTail isLatestItem={isLatestItem} notice={notice} rowId={rowId} />;
});

export default ModelWaitNotice;
