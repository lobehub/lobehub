'use client';

import type { TopicSkillCaptureState } from '@lobechat/types';
import { Button, Flexbox } from '@lobehub/ui';
import { ArrowRightIcon, SparklesIcon } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NoticeAlert } from '@/components/NoticeAlert';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useClientDataSWR } from '@/libs/swr';
import { agentSignalService } from '@/services/agentSignal';
import { useChatStore } from '@/store/chat';
import { shinyTextStyles } from '@/styles';

/** How often a running capture re-checks its topic state, at first and once it runs long. */
const RUNNING_REFRESH_MS = 5000;
const LONG_RUNNING_REFRESH_MS = 30_000;
const LONG_RUNNING_AFTER_MS = 3 * 60_000;
/** Past this the bar stops polling; reopening the conversation checks again. */
const REFRESH_TIMEOUT_MS = 30 * 60_000;

/** Poll interval for a capture state: backs off, then stops; settled states never poll. */
const getRefreshInterval = (state?: TopicSkillCaptureState) => {
  if (state?.status !== 'running') return 0;
  const elapsed = Date.now() - new Date(state.at).getTime();
  if (elapsed > REFRESH_TIMEOUT_MS) return 0;

  return elapsed > LONG_RUNNING_AFTER_MS ? LONG_RUNNING_REFRESH_MS : RUNNING_REFRESH_MS;
};
/** Tools named in the offer, so the sentence stays one line on desktop. */
const OFFER_TOOL_LIMIT = 3;

/** `lobe-web-browsing/search` reads better as `search`; the identifier is noise in the copy. */
const toolLabel = (key: string) => key.split('/').pop() || key;

interface SkillCaptureBarProps {
  agentId: string;
  /** Changes when the conversation gains messages, so a finished run re-checks the offer. */
  revision: number;
  topicId: string;
}

/**
 * The end-of-conversation entry that saves a repeated tool workflow as a skill.
 *
 * Shown once the same agent ran the same workflow in three topics (the server decides). One
 * click starts a skill-management sub-agent in a thread of this topic and opens that thread
 * beside the conversation, so the user watches it read the workflow and write the skill — no
 * Labs switch involved. While it runs the line shimmers and can reopen the thread; when it
 * lands the line names the skill.
 * Dismissing or saving hides the offer for that workflow everywhere.
 */
const SkillCaptureBar = memo<SkillCaptureBarProps>(({ agentId, revision, topicId }) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const [pending, setPending] = useState<'capture' | 'dismiss'>();
  const refreshThreads = useChatStore((s) => s.refreshThreads);
  const openThreadInPortal = useChatStore((s) => s.openThreadInPortal);

  /** Opens the run's thread beside the conversation, so the user watches the skill being made. */
  const openRun = useCallback(
    async (state?: TopicSkillCaptureState) => {
      if (!state?.threadId) return;
      await refreshThreads(topicId);
      openThreadInPortal(state.threadId, state.sourceMessageId);
    },
    [openThreadInPortal, refreshThreads, topicId],
  );

  const { data, mutate } = useClientDataSWR(
    ['skill-capture-suggestion', agentId, topicId, revision],
    () => agentSignalService.getSkillCaptureSuggestion({ agentId, topicId }),
    {
      refreshInterval: (latest) => getRefreshInterval(latest?.state),
      refreshWhenHidden: false,
      revalidateOnFocus: false,
    },
  );

  const act = useCallback(
    async (action: 'capture' | 'dismiss') => {
      setPending(action);
      try {
        const state =
          action === 'capture'
            ? await agentSignalService.captureSkill({ agentId, topicId })
            : await agentSignalService.dismissSkillCapture({ agentId, topicId });
        await mutate((current) => current && { ...current, eligible: false, state }, {
          revalidate: false,
        });
        if (action === 'capture') await openRun(state);
      } catch {
        await mutate((current) =>
          current
            ? {
                ...current,
                eligible: false,
                state: { at: new Date().toISOString(), status: 'failed', toolKeys: [] },
              }
            : current,
        );
      } finally {
        setPending(undefined);
      }
    },
    [agentId, mutate, openRun, topicId],
  );

  if (!data) return null;
  const state = data.state;

  if (state?.status === 'dismissed') return null;

  if (state?.status === 'running') {
    return (
      <Flexbox horizontal align={'center'} gap={8} paddingBlock={8} paddingInline={16}>
        <span className={shinyTextStyles.shinyText}>{t('skillCapture.running')}</span>
        {state.threadId && (
          <Button size={'small'} type={'text'} onClick={() => openRun(state)}>
            {t('skillCapture.watch')}
          </Button>
        )}
      </Flexbox>
    );
  }

  if (state?.status === 'done') {
    return (
      <Flexbox paddingBlock={8} paddingInline={16}>
        <NoticeAlert
          showIcon
          icon={SparklesIcon}
          type={state.skillDocumentId ? 'success' : 'info'}
          action={
            state.skillDocumentId ? (
              <Button
                icon={ArrowRightIcon}
                iconPosition={'end'}
                size={'small'}
                onClick={() => navigate(`/agent/${agentId}/skills`)}
              >
                {t('skillCapture.view')}
              </Button>
            ) : undefined
          }
          title={
            state.skillDocumentId
              ? t('skillCapture.done', { title: state.skillTitle ?? '' })
              : t('skillCapture.doneCovered')
          }
        />
      </Flexbox>
    );
  }

  if (state?.status === 'failed') {
    return (
      <Flexbox paddingBlock={8} paddingInline={16}>
        <NoticeAlert
          showIcon
          title={t('skillCapture.failed')}
          type={'warning'}
          action={
            <Button loading={pending === 'capture'} size={'small'} onClick={() => act('capture')}>
              {t('skillCapture.retry')}
            </Button>
          }
        />
      </Flexbox>
    );
  }

  if (!data.eligible) return null;

  return (
    <Flexbox paddingBlock={8} paddingInline={16}>
      <NoticeAlert
        showIcon
        icon={SparklesIcon}
        type={'info'}
        action={
          <Flexbox horizontal gap={8}>
            <Button
              disabled={pending === 'capture'}
              loading={pending === 'dismiss'}
              size={'small'}
              type={'text'}
              onClick={() => act('dismiss')}
            >
              {t('skillCapture.dismiss')}
            </Button>
            <Button
              disabled={pending === 'dismiss'}
              loading={pending === 'capture'}
              size={'small'}
              type={'primary'}
              onClick={() => act('capture')}
            >
              {t('skillCapture.save')}
            </Button>
          </Flexbox>
        }
        title={t('skillCapture.offer', {
          count: data.topicCount,
          tools: (data.tools ?? []).slice(0, OFFER_TOOL_LIMIT).map(toolLabel).join(', '),
        })}
      />
    </Flexbox>
  );
});

SkillCaptureBar.displayName = 'SkillCaptureBar';

export default SkillCaptureBar;
