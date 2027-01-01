'use client';

import type { TopicIssue } from '@lobechat/conversation-flow';
import { Button, Flexbox, Icon, Skeleton, Text, toast, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleAlert, CircleCheck, EyeOff, Stethoscope } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import InlineErrorText from '@/components/InlineErrorText';
import { type InlineErrorState, toInlineError } from '@/components/InlineErrorText/errorDetail';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { messageService } from '@/services/message';
import { useChatStore } from '@/store/chat';
import { densityTokens } from '@/styles/density.stylex';

export interface TopicDoctorContentProps {
  agentId?: string | null;
  topicId: string;
}

const styles = stylex.create({
  issue: {
    padding: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '8px',
  },
});

const TopicDoctorContent = memo<TopicDoctorContentProps>(({ agentId, topicId }) => {
  const { t } = useTranslation(['topic', 'common']);
  const { close } = useModalContext();
  const refreshMessages = useChatStore((s) => s.refreshMessages);

  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<InlineErrorState | null>(null);

  const { data, error, isLoading, mutate } = useSWR(['topic-doctor', agentId, topicId], () =>
    messageService.diagnoseTopic({ agentId, topicId }),
  );

  if (isLoading) return <Skeleton.Text rows={3} />;

  // Without this the check failing would leave the skeleton up forever: SWR clears `isLoading`
  // but never produces `data`, so a `!data` skeleton has no way back.
  if (error || !data)
    return (
      <Flexbox align={'center'} gap={12} paddingBlock={24}>
        <Icon color={cssVar.colorError} icon={CircleAlert} size={ICON_DISPLAY_SIZE.sm} />
        <Text>{t('doctor.checkFailed')}</Text>
        <Button onClick={() => mutate()}>{t('retry', { ns: 'common' })}</Button>
      </Flexbox>
    );

  const { hiddenCount, issues, patch } = data;

  if (issues.length === 0)
    return (
      <Flexbox align={'center'} gap={12} paddingBlock={24}>
        <Icon color={cssVar.colorSuccess} icon={CircleCheck} size={ICON_DISPLAY_SIZE.sm} />
        <Text>{t('doctor.healthy')}</Text>
      </Flexbox>
    );

  const describe = (issue: TopicIssue) => {
    const count = issue.hiddenMessageIds.length;
    switch (issue.kind) {
      case 'concurrent-fork': {
        return t('doctor.issue.concurrent-fork', { count });
      }
      case 'stale-branch-index': {
        return t('doctor.issue.stale-branch-index', { count });
      }
      case 'orphan-signal-turn': {
        return t('doctor.issue.orphan-signal-turn', { count });
      }
      // Nothing is hidden here — the section renders, but on its own root: out of order and
      // cut off from the model's context. The count is the section being reconnected.
      case 'segment-split': {
        return t('doctor.issue.segment-split', {
          count: issue.reattachedMessageIds?.length ?? 0,
        });
      }
      // The one shape that cannot be undone: these rows reached the database with nothing in
      // them, so the text is simply gone.
      case 'lost-content': {
        return t('doctor.issue.lostContent', { count: issue.lostMessageIds?.length ?? 0 });
      }
    }
  };

  const handleRepair = async () => {
    setRepairing(true);
    setRepairError(null);
    try {
      const { restoredMessageIds } = await messageService.repairTopic({ agentId, topicId });
      await refreshMessages({ agentId: agentId ?? undefined, topicId });
      toast.success(t('doctor.repaired', { count: restoredMessageIds.length }));
      close();
    } catch (error) {
      console.error('[TopicDoctor] Failed to repair topic:', error);
      setRepairError(toInlineError(t('doctor.repairFailedRetry'), error));
    } finally {
      setRepairing(false);
    }
  };

  return (
    <Flexbox gap={16}>
      {hiddenCount > 0 && (
        <Flexbox horizontal align={'center'} gap={8}>
          <Icon color={cssVar.colorWarning} icon={EyeOff} />
          <Text>{t('doctor.summary', { count: hiddenCount })}</Text>
        </Flexbox>
      )}

      <Flexbox gap={8}>
        {issues.map((issue) => (
          <Flexbox
            horizontal
            align={'flex-start'}
            className={stylex.props(styles.issue).className}
            gap={8}
            key={issue.messageId}
          >
            <Icon
              color={issue.repairable ? cssVar.colorWarning : cssVar.colorTextQuaternary}
              icon={CircleAlert}
            />
            <Flexbox gap={2}>
              <Text>{describe(issue)}</Text>
              {!issue.repairable && <Text type={'secondary'}>{t('doctor.notRepairable')}</Text>}
            </Flexbox>
          </Flexbox>
        ))}
      </Flexbox>

      {repairError && (
        <InlineErrorText detail={repairError.detail}>{repairError.summary}</InlineErrorText>
      )}

      <Flexbox horizontal gap={8} justify={'flex-end'}>
        <Button onClick={close}>{t('cancel', { ns: 'common' })}</Button>
        <Button
          disabled={patch.length === 0}
          icon={Stethoscope}
          loading={repairing}
          variant={'primary'}
          onClick={handleRepair}
        >
          {t('doctor.repair')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

TopicDoctorContent.displayName = 'TopicDoctorContent';

export default TopicDoctorContent;
