import { AGENT_CHAT_URL } from '@lobechat/const';
import type { PlatformAgentSummary } from '@lobechat/types';
import { toPlatformAgentSlug } from '@lobechat/types';
import { Icon, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { RowAddAction } from '@/features/Settings/skill/features/RowActions';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useClientDataSWR } from '@/libs/swr';
import { agentService } from '@/services/agent';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';
import { useDensityTokens } from '@/styles/density';

import { catalogRowStyles } from '../Catalog/rowStyles';
import { agentGridStyles, AgentSection } from './AgentSection';
import MarketAgentAvatar from './MarketAgentAvatar';

const styles = stylex.create({
  added: {
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 4,
    paddingInline: 8,
    fontSize: 13,
    color: cssVar.colorTextTertiary,
  },
});

const PlatformAgentRow = memo<{ agent: PlatformAgentSummary }>(({ agent }) => {
  const { t } = useTranslation('discover');
  const navigate = useWorkspaceAwareNavigate();
  const { allowed: canCreate } = usePermission('create_content');
  const { fontSize, listIconSize } = useDensityTokens();
  const refreshAgentList = useHomeStore((s) => s.refreshAgentList);
  const localId = useHomeStore(
    (s) =>
      homeAgentListSelectors
        .allAgents(s)
        .find((item) => item.slug === toPlatformAgentSlug(agent.id))?.id,
  );
  const [pending, setPending] = useState(false);

  const open = (agentId: string) => navigate(AGENT_CHAT_URL(agentId));

  const add = async () => {
    if (pending) return;
    setPending(true);
    try {
      const { agentId } = await agentService.addPlatformAgent(agent.id);
      await refreshAgentList();
      toast.success(t('marketplaceAgents.installed', { name: agent.title }));
      open(agentId);
    } catch (error) {
      console.error('[Marketplace] Failed to add a platform Agent', error);
      toast.error(t('marketplaceAgents.addFailed'));
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      {...stylex.props(catalogRowStyles.row)}
      data-testid={'platform-agent-item'}
      onClick={() => (localId ? open(localId) : add())}
    >
      <MarketAgentAvatar
        avatar={agent.avatar}
        identifier={agent.id}
        size={listIconSize}
        title={agent.title}
      />
      <span {...stylex.props(catalogRowStyles.text)}>
        <Text ellipsis fontSize={fontSize} weight={500}>
          {agent.title}
        </Text>
        <Text ellipsis fontSize={12} type={'secondary'}>
          {agent.description || t('marketplaceAgents.noDescription')}
        </Text>
      </span>
      <span {...stylex.props(catalogRowStyles.action)} onClick={(event) => event.stopPropagation()}>
        {localId ? (
          <span {...stylex.props(styles.added)}>
            <Icon icon={CheckIcon} size={14} />
            {t('marketplaceAgents.added')}
          </span>
        ) : (
          <RowAddAction
            disabled={!canCreate}
            label={t('marketplaceAgents.add')}
            loading={pending}
            onClick={add}
          />
        )}
      </span>
    </div>
  );
});

PlatformAgentRow.displayName = 'MarketplacePlatformAgentRow';

/**
 * Agents the deployment itself publishes. Added as a live copy that follows the
 * platform's updates; hidden when there are none (always, in the open-source build).
 */
const PlatformAgentSection = memo(() => {
  const { t } = useTranslation('discover');
  const { data } = useClientDataSWR('platform-agents', () => agentService.listPlatformAgents(), {
    revalidateOnFocus: false,
  });

  if (!data || data.length === 0) return null;

  return (
    <AgentSection count={data.length} title={t('marketplaceAgents.platform.title')}>
      <div {...stylex.props(agentGridStyles.grid)}>
        {data.map((agent) => (
          <PlatformAgentRow agent={agent} key={agent.id} />
        ))}
      </div>
    </AgentSection>
  );
});

PlatformAgentSection.displayName = 'MarketplacePlatformAgentSection';

export default PlatformAgentSection;
