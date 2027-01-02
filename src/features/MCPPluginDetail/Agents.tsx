'use client';

import { Center, cssVar, Grid, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { InboxIcon, ServerCrash } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { VirtuosoGrid } from 'react-virtuoso';

import { ArticleSkeleton } from '@/components/Skeleton';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import AgentItem from '@/features/SkillStore/SkillDetail/AgentItem';
import AgentsFooter, {
  type AgentsFooterContext,
} from '@/features/SkillStore/SkillDetail/AgentsFooter';
import { agentListStyles as styles } from '@/features/SkillStore/SkillDetail/style';
import { usePluginAgentList } from '@/features/SkillStore/SkillDetail/usePluginAgentList';

import { useDetailContext } from './DetailProvider';

interface AgentsProps {
  inModal?: boolean;
}

const Agents = memo<AgentsProps>(({ inModal }) => {
  const { t } = useTranslation('discover');
  const { identifier } = useDetailContext();

  const { error, isEmpty, isInitialLoading, isLoadingMore, items, loadMore, pageError, retry } =
    usePluginAgentList(identifier);

  // Initial loading state
  if (isInitialLoading) {
    return (
      <Grid gap={12} rows={2} width={'100%'}>
        {Array.from({ length: 4 }).map((_, index) => (
          <ArticleSkeleton avatar={40} key={index} rows={1} />
        ))}
      </Grid>
    );
  }

  // Error state
  if (error) {
    return (
      <Center gap={12} padding={40}>
        <Icon color={cssVar.colorTextDescription} icon={ServerCrash} size={ICON_DISPLAY_SIZE.xxl} />
        <Text type={'secondary'}>{t('mcp.details.agents.networkError')}</Text>
      </Center>
    );
  }

  // Empty state
  if (isEmpty) {
    return (
      <Center gap={12} padding={40}>
        <Icon color={cssVar.colorTextDescription} icon={InboxIcon} size={ICON_DISPLAY_SIZE.xxl} />
        <Text type={'secondary'}>{t('mcp.details.agents.empty')}</Text>
      </Center>
    );
  }

  // Use VirtuosoGrid for rendering
  return (
    <VirtuosoGrid<(typeof items)[number], AgentsFooterContext>
      components={{ Footer: AgentsFooter }}
      data={items}
      endReached={loadMore}
      increaseViewportBy={typeof window !== 'undefined' ? window.innerHeight : 0}
      itemClassName={stylex.props(styles.item).className}
      itemContent={(_, item) => <AgentItem key={item.identifier} {...item} />}
      listClassName={stylex.props(styles.list).className}
      overscan={24}
      style={inModal ? { height: '50vh', width: '100%' } : { width: '100%' }}
      useWindowScroll={!inModal}
      context={{
        isLoadingMore,
        message: t('mcp.details.agents.networkError'),
        onRetry: retry,
        pageError,
      }}
    />
  );
});

export default Agents;
