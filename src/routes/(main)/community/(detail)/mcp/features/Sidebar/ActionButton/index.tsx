'use client';

import { useDetailContext } from '@/features/MCPPluginDetail/DetailProvider';
import { MarketMcpInstallActions } from '@/features/MCPPluginDetail/MarketMcpInstallActions';
import { useMcpInstallDeepLink } from '@/features/MCPPluginDetail/useMcpInstallDeepLink';

const ActionButton = () => {
  const { haveCloudEndpoint, identifier, name } = useDetailContext();
  const { consume, requested } = useMcpInstallDeepLink();

  return (
    <MarketMcpInstallActions
      autoInstall={requested}
      haveCloudEndpoint={haveCloudEndpoint}
      identifier={identifier}
      name={name}
      onAutoInstallHandled={consume}
    />
  );
};

export default ActionButton;
