'use client';

import { agentDisplayName } from '@lobechat/types';
import { Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronLeftIcon } from 'lucide-react';
import { memo, type MouseEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { isDesktop } from '@/const/version';
import AgentDocumentsGroup, {
  type ResourceFilter,
} from '@/features/Conversation/WorkingSidebar/ResourcesSection/AgentDocumentsGroup';
import { appNavigate } from '@/features/Electron/navigation/appNavigate';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import ToggleLeftPanelButton from '@/features/NavPanel/ToggleLeftPanelButton';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { resolveExecutionTarget } from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';

import { useAgentChatPath } from '../useAgentChatPath';

const styles = stylex.create({
  backLink: {
    display: 'flex',
    gap: '2px',
    alignItems: 'center',
    width: 'fit-content',
    paddingBlock: '3px',
    paddingInlineStart: '4px',
    paddingInlineEnd: '6px',
    borderRadius: '6px',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorTextSecondary },
    textDecoration: 'none',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': 'none', ':hover': 'none' },
    transition: 'color 150ms ease, background 150ms ease',
  },
  body: { overflowY: 'auto', height: '100%' },
});

const AgentDocumentSidebarContent = memo(() => {
  const { t } = useTranslation('chat');
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const { aid: agentId = '', skillId } = useActiveRouteParams<{
    aid?: string;
    skillId?: string;
  }>();
  // The route picks the tab (a skill page opens on Skills, a document on
  // Documents); clicking a tab only switches the list until the route changes.
  const routeFilter: ResourceFilter = skillId ? 'skills' : 'documents';
  const [filter, setFilter] = useState<ResourceFilter>(routeFilter);
  useEffect(() => setFilter(routeFilter), [routeFilter]);
  const agentMeta = useAgentStore(agentSelectors.getAgentMetaById(agentId));
  const agentTitle = agentDisplayName(agentMeta, t('untitledAgent'));
  const agentPath = buildWorkspaceAwarePath(useAgentChatPath(agentId), activeWorkspaceSlug);
  const isHetero = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const workingDirectory = useEffectiveWorkingDirectory(agentId);
  const agencyConfig = useAgentStore((s) =>
    agentId ? agentByIdSelectors.getAgencyConfigById(agentId)(s) : undefined,
  );
  const deviceRoutingAvailable = useIsGatewayModeEnabled(agentId);
  const isWorkspaceAgent = useAgentStore((s) =>
    agentId ? agentByIdSelectors.isWorkspaceAgentById(agentId)(s) : false,
  );
  const effectiveTarget = resolveExecutionTarget(agencyConfig, {
    clientExecutionAvailable: isDesktop,
    deviceRoutingAvailable,
    isHetero,
    workspaceScoped: isWorkspaceAgent,
  });
  const remoteDeviceId =
    effectiveTarget === 'device' && agencyConfig?.boundDeviceId
      ? agencyConfig.boundDeviceId
      : undefined;

  const handleBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;

    event.preventDefault();
    appNavigate(agentPath, { escape: true });
  };

  const header = (
    <Flexbox
      horizontal
      align={'center'}
      flex={'none'}
      justify={'space-between'}
      padding={'8px 6px'}
    >
      <a {...stylex.props(styles.backLink)} href={agentPath} onClick={handleBack}>
        <Icon icon={ChevronLeftIcon} />
        {t('agentDocument.backToAgent', { name: agentTitle })}
      </a>
      <ToggleLeftPanelButton drawerOnly />
    </Flexbox>
  );

  const body = (
    <Flexbox className={stylex.props(styles.body).className} paddingInline={8} width={'100%'}>
      <AgentDocumentsGroup
        pageMode
        activeFilter={filter}
        deviceId={remoteDeviceId}
        openMode="route"
        showLocalProjectSkills={false}
        style={{ flex: 1, minHeight: 0 }}
        workingDirectory={workingDirectory}
        onFilterChange={setFilter}
      />
    </Flexbox>
  );

  return <SideBarLayout body={body} header={header} />;
});

AgentDocumentSidebarContent.displayName = 'AgentDocumentSidebarContent';

export default AgentDocumentSidebarContent;
