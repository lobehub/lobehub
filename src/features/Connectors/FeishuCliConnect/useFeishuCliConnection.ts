import type { FeishuCliConnectionState } from '@lobechat/const';
import { useCallback } from 'react';

import { useClientDataSWR } from '@/libs/swr';
import { feishuCliConnectorService } from '@/services/feishuCliConnector';
import { useToolStore } from '@/store/tool';

const FEISHU_CLI_STATUS_KEY = 'connector/feishuCliStatus';

/**
 * The user's personal Feishu CLI connection. Read through its own query
 * because a workspace's connector list never includes a personal row.
 */
export const useFeishuCliConnection = (enabled = true) => {
  const { data, error, isLoading, mutate } = useClientDataSWR(
    enabled ? FEISHU_CLI_STATUS_KEY : null,
    () => feishuCliConnectorService.status(),
    { revalidateOnFocus: false },
  );

  const refresh = useCallback(async () => {
    await Promise.all([mutate(), useToolStore.getState().fetchConnectors()]);
  }, [mutate]);

  const disconnect = useCallback(async () => {
    await feishuCliConnectorService.disconnect();
    await refresh();
  }, [refresh]);

  return {
    connectorId: data?.connectorId ?? undefined,
    disconnect,
    error,
    loading: isLoading,
    ready: !!data,
    refresh,
    state: (data?.state ?? 'none') as FeishuCliConnectionState,
  };
};
