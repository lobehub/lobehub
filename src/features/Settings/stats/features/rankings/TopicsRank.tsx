import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { BarList } from '@lobehub/charts';
import { ActionIcon, cssVar, Icon } from '@lobehub/ui';
import { MaximizeIcon, MessageSquareIcon } from 'lucide-react';
import qs from 'query-string';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import ImperativeModal from '@/components/ImperativeModal';
import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import Link from '@/libs/router/Link';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';
import { statsActions, statsSelectors, useStatsStore } from '@/store/stats';
import { type TopicRankItem } from '@/types/topic';

import StatsFormGroup from '../components/StatsFormGroup';

export const TopicsRank = memo<{ mobile?: boolean }>(({ mobile }) => {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation('auth');
  const navigate = useWorkspaceAwareNavigate();
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);
  const { error, revalidate } = statsActions.useFetchRank('topics');
  // A restored empty ranking stays unsettled until the server confirms it, so
  // a failed refresh surfaces the error instead of an endless loading state.
  const data = useStatsStore(statsSelectors.settledRank('topics'));
  const loading = !data;

  const showExtra = Boolean(data && data?.length > 5);

  const mapData = (item: TopicRankItem) => {
    // Topics without an agentId fall back to the inbox agent, mirroring the
    // previous `sessionId || INBOX` behavior in the agent-centric model.
    const agentId = item.agentId ?? inboxAgentId;
    const path = agentId ? AGENT_CHAT_TOPIC_URL(agentId, item.id) : '/';
    const link =
      mobile && agentId
        ? qs.stringifyUrl({ query: { showMobileWorkspace: true }, url: path })
        : path;
    return {
      icon: (
        <Icon color={cssVar.colorTextDescription} icon={MessageSquareIcon} size={ICON_SIZE.md} />
      ),
      link,
      name: (
        <Link href={link} style={{ color: 'inherit' }}>
          {item.title}
        </Link>
      ),
      value: item.count,
    };
  };

  return (
    <>
      <StatsFormGroup
        fontSize={16}
        title={t('stats.topicsRank.title')}
        extra={
          showExtra && (
            <ActionIcon icon={MaximizeIcon} size={'small'} onClick={() => setOpen(true)} />
          )
        }
      >
        <AsyncBoundary
          data={data}
          error={error}
          errorVariant={'block'}
          onRetry={() => revalidate()}
        >
          <BarList
            data={data?.slice(0, 5).map((item) => mapData(item)) || []}
            height={220}
            leftLabel={t('stats.topicsRank.left')}
            loading={loading}
            rightLabel={t('stats.topicsRank.right')}
            noDataText={{
              desc: t('stats.empty.desc'),
              title: t('stats.empty.title'),
            }}
            onValueChange={(item) => navigate(item.link)}
          />
        </AsyncBoundary>
      </StatsFormGroup>
      {showExtra && (
        <ImperativeModal
          footer={null}
          loading={loading}
          open={open}
          title={t('stats.topicsRank.title')}
          onCancel={() => setOpen(false)}
        >
          <BarList
            data={data?.map((item) => mapData(item)) || []}
            height={340}
            leftLabel={t('stats.topicsRank.left')}
            loading={loading}
            rightLabel={t('stats.topicsRank.right')}
            onValueChange={(item) => navigate(item.link)}
          />
        </ImperativeModal>
      )}
    </>
  );
});

export default TopicsRank;
