import { Flexbox, ScrollShadow } from '@lobehub/ui';
import { memo } from 'react';

import { isDesktop } from '@/const/version';
import { useDetailContext } from '@/features/MCPPluginDetail/DetailProvider';
import { canInstallMcpOnWeb } from '@/helpers/mcpDeployment';
import { useQuery } from '@/hooks/useQuery';
import { useServerConfigStore } from '@/store/serverConfig';
import { McpNavKey } from '@/types/discover';

import ActionButton from './ActionButton';
import LocalOnlyGuide from './LocalOnlyGuide';
import Related from './Related';
import ServerConfig from './ServerConfig';
import TocList from './TocList';

/**
 * Install button where this app can install the server: always on desktop; on
 * the web only for an HTTP or Market-hosted server (the same rule
 * `installMCPPlugin` follows). Otherwise how to run it on a computer.
 */
const InstallEntry = () => {
  const { deploymentOptions, haveCloudEndpoint } = useDetailContext();
  const deviceGatewayConfigured = useServerConfigStore(
    (s) => !!s.serverConfig.deviceGatewayConfigured,
  );
  const installable =
    isDesktop ||
    canInstallMcpOnWeb(deploymentOptions, haveCloudEndpoint, { deviceGatewayConfigured });

  return installable ? (
    <Flexbox>
      <ActionButton />
    </Flexbox>
  ) : (
    <LocalOnlyGuide />
  );
};

const Sidebar = memo<{ mobile?: boolean }>(({ mobile }) => {
  const { activeTab = McpNavKey.Overview } = useQuery() as { activeTab: McpNavKey };

  if (mobile) {
    if (activeTab !== McpNavKey.Overview) return;
    return (
      <Flexbox gap={32}>
        <InstallEntry />
        <ServerConfig />
      </Flexbox>
    );
  }

  return (
    <ScrollShadow
      hideScrollBar
      flex={'none'}
      gap={32}
      size={4}
      width={360}
      style={{
        maxHeight: 'calc(100vh - 76px)',
        paddingBottom: 24,
        position: 'sticky',
        top: 16,
      }}
    >
      <InstallEntry />
      {activeTab !== McpNavKey.Deployment && <ServerConfig />}
      <TocList />
      {![McpNavKey.Overview, McpNavKey.Schema, McpNavKey.Related].includes(activeTab) && (
        <Related />
      )}
    </ScrollShadow>
  );
});

export default Sidebar;
