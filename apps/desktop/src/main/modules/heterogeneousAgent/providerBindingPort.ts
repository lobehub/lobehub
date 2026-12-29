import type {
  HeterogeneousProviderBindingReference,
  HeterogeneousProviderBindingRuntime,
  ServerDefaultHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type {
  ServerDefaultHeterogeneousModelDescriptor,
  ServerDefaultHeterogeneousRelayInvocation,
} from '@lobechat/types';

import {
  callLambdaMutation,
  type RemoteServerAuth,
} from '@/modules/heterogeneousAgent/fileStorePort';

export const getProviderBindingRuntime = async (
  auth: RemoteServerAuth,
  reference: Extract<HeterogeneousProviderBindingReference, { kind: 'provider' }>,
): Promise<HeterogeneousProviderBindingRuntime> => {
  const serverUrl = await auth.getServerUrl();
  const accessToken = await auth.getAccessToken();
  if (!serverUrl || !accessToken) {
    throw new Error('LobeHub Provider binding requires an authenticated Desktop session.');
  }

  return callLambdaMutation<HeterogeneousProviderBindingRuntime>(
    { accessToken, serverUrl },
    'aiProvider.getProviderBindingRuntime',
    { id: reference.apiConfig.providerId },
  );
};

export interface ServerDefaultOperationBinding {
  endpoint: string;
  model: 'lobehub-default';
  token: string;
}

export interface ServerDefaultOperationSettlement {
  relayInvocation?: ServerDefaultHeterogeneousRelayInvocation | null;
  success: true;
}

const getAuthenticatedServer = async (auth: RemoteServerAuth) => {
  const serverUrl = await auth.getServerUrl();
  const accessToken = await auth.getAccessToken();
  if (!serverUrl || !accessToken) {
    throw new Error('Server-default execution requires an authenticated Desktop session.');
  }
  return { accessToken, serverUrl };
};

export const beginServerDefaultOperation = async (
  auth: RemoteServerAuth,
  input: {
    agentType: ServerDefaultHeterogeneousAgentType;
    agentId?: string;
    model: string;
    operationId: string;
    topicId: string;
  },
): Promise<ServerDefaultOperationBinding> => {
  const server = await getAuthenticatedServer(auth);
  const result = await callLambdaMutation<Omit<ServerDefaultOperationBinding, 'endpoint'>>(
    server,
    'aiAgent.beginServerDefaultHeterogeneousOperation',
    input,
  );
  return { ...result, endpoint: server.serverUrl.replace(/\/$/, '') };
};

export const describeServerDefaultModel = async (
  auth: RemoteServerAuth,
  input: { agentType: ServerDefaultHeterogeneousAgentType; model: string },
): Promise<ServerDefaultHeterogeneousModelDescriptor> =>
  callLambdaMutation<ServerDefaultHeterogeneousModelDescriptor>(
    await getAuthenticatedServer(auth),
    'aiAgent.describeServerDefaultHeterogeneousModel',
    input,
  );

export const getServerDefaultEndpoint = async (auth: RemoteServerAuth): Promise<string> =>
  (await getAuthenticatedServer(auth)).serverUrl.replace(/\/$/, '');

export const settleServerDefaultOperation = async (
  auth: RemoteServerAuth,
  input: {
    cancelled?: boolean;
    /** Why the run failed; the server has no other source for it. */
    error?: { message: string };
    operationId: string;
    result?: 'done' | 'error';
  },
): Promise<ServerDefaultOperationSettlement> => {
  const server = await getAuthenticatedServer(auth);
  return callLambdaMutation<ServerDefaultOperationSettlement>(
    server,
    input.cancelled
      ? 'aiAgent.cancelServerDefaultHeterogeneousOperation'
      : 'aiAgent.finishServerDefaultHeterogeneousOperation',
    input.cancelled
      ? { operationId: input.operationId }
      : {
          ...(input.error && { error: { message: input.error.message.slice(0, 4000) } }),
          operationId: input.operationId,
          result: input.result ?? 'error',
        },
  );
};
