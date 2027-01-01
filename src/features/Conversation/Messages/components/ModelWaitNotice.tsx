import { textStyles } from '@lobehub/ui';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import type { ModelWaitNotice as Notice } from '@/store/chat/slices/operation/types';
import { shinyTextStyles } from '@/styles/loading';
import { sx } from '@/styles/sx';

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

interface ModelWaitNoticeProps {
  /** The messages this place stands for. */
  ids: string[];
}

/**
 * The server says that the model keeps this answer waiting. Shown below whatever there is of it, and
 * takes the place of {@link ContentLoading}.
 */
const ModelWaitNotice = memo<ModelWaitNoticeProps>(({ ids }) => {
  const notice = useChatStore(operationSelectors.getModelWaitByMessages(ids));
  return (
    notice && (
      <NoticeText key={notice.startedAt} stage={notice.stage} startedAt={notice.startedAt} />
    )
  );
});

export default ModelWaitNotice;
