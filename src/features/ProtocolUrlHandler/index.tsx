'use client';

import { type McpInstallSchema, useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { useCallback, useState } from 'react';

import { type McpInstallRequest } from '@/features/ProtocolUrlHandler/InstallPlugin/types';

import PluginInstallConfirmModal from './InstallPlugin';

const ProtocolUrlHandler = () => {
  const [installRequest, setInstallRequest] = useState<McpInstallRequest | null>(null);

  const handleMcpInstallRequest = useCallback(
    (data: { marketId?: string; pluginId: string; schema?: McpInstallSchema }) => {
      // Pass raw data to child component for processing
      setInstallRequest(data as McpInstallRequest);
    },
    [],
  );

  const handleComplete = useCallback(() => {
    setInstallRequest(null);
  }, []);

  useWatchBroadcast('mcpInstallRequest', handleMcpInstallRequest);

  return <PluginInstallConfirmModal installRequest={installRequest} onComplete={handleComplete} />;
};

export default ProtocolUrlHandler;
