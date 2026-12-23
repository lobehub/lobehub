import { CLIENT_LLM_WAIT_CAPABILITY, LLM_RELAY_CAPABILITY } from '@lobechat/agent-gateway-client';
import type { ExecAgentLlmExecutor } from '@lobechat/types';
import { isLocalProvider } from 'model-bank/modelProviders';

import { initializeWithClientStore } from '@/services/chat/mecha/clientModelRuntime';
import { aiProviderSelectors, getAiInfraStoreState, useAiInfraStore } from '@/store/aiInfra';
import { getServerConfigStoreState } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { subscribeLlmRelayChannel } from './channelSubscription';
import { getLlmRelayClientId } from './clientId';
import { LlmRelayExecutor } from './executor';
import { OneShotRelay } from './oneShot';

export { getLlmRelayClientId } from './clientId';
export type { ExecuteRelayCallOptions } from './executor';
export type { OneShotRelayHandle } from './oneShot';

/**
 * The page-wide relay executor. Runs on this client's own provider
 * configuration (key vaults, base URL), exactly like the client-side fetch
 * path of `chatService`.
 */
export const llmRelayExecutor = new LlmRelayExecutor({
  createRuntime: ({ payload, provider, runtimeProvider }) =>
    initializeWithClientStore({ payload, provider, runtimeProvider }),
});

const getConfigState = () =>
  (typeof window !== 'undefined' ? window.global_serverConfigStore?.getState() : undefined) ??
  getServerConfigStoreState();

const isLlmRelayEnabled = () => !!getConfigState()?.featureFlags?.enableLlmRelay;

/** A deployment that can relay calls back to this tab (Agent Gateway + Redis). */
const isLlmRelayDeploymentAvailable = () => {
  const serverConfig = getConfigState()?.serverConfig;
  return !!serverConfig?.agentGatewayUrl && !!serverConfig.llmRelayAvailable;
};

/**
 * Whether the server relays calls to `provider` back to this tab. The
 * `agent_llm_relay` rollout covers every device-only provider; local providers
 * (Ollama, LM Studio, …) are relayed on any deployment that can relay, because
 * a hosted server can never reach them itself.
 */
export const isProviderRelayed = (provider: string | undefined): boolean =>
  !!provider &&
  isLlmRelayDeploymentAvailable() &&
  (isLlmRelayEnabled() || isLocalProvider(provider));

/** How long a one-shot call waits for the provider runtime state to load. */
const PROVIDER_STATE_WAIT_MS = 5000;

const isProviderRuntimeStateKnown = () =>
  aiProviderSelectors.isInitAiProviderRuntimeState(getAiInfraStoreState());

/**
 * Nothing when the provider runtime state is loaded; else resolves once it is,
 * or after {@link PROVIDER_STATE_WAIT_MS}: whether a custom provider runs on
 * the device (private base URL, `fetchOnClient`) is only known from it.
 */
const waitForProviderRuntimeState = () => {
  if (isProviderRuntimeStateKnown()) return;

  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(done, PROVIDER_STATE_WAIT_MS);
    const unsubscribe = useAiInfraStore.subscribe(() => {
      if (isProviderRuntimeStateKnown()) done();
    });
  });
};

/**
 * The page-wide one-shot relay: LLM calls this tab asks the server for (preset
 * tasks, structured output, model lists) whose provider only this device can
 * reach are relayed back here instead of being called from the browser.
 * Active on a deployment that can relay (Agent Gateway + Redis) within the
 * `agent_llm_relay` rollout, and for local providers on any such deployment;
 * elsewhere `oneShotRelay.run` just makes the request.
 */
export const oneShotRelay = new OneShotRelay({
  // `llmRelayAvailable`: the server can relay (gateway + Redis); otherwise it
  // would call a device-only provider itself, so keep the browser path.
  isAvailable: (provider) =>
    provider ? isProviderRelayed(provider) : isLlmRelayDeploymentAvailable(),
  isDeviceProvider: (provider) =>
    aiProviderSelectors.isProviderFetchOnClient(provider)(getAiInfraStoreState()),
  endOperation: (operationId) => llmRelayExecutor.cancelOperation(operationId),
  onCancel: (data) => llmRelayExecutor.cancel(data),
  onExecute: (data) => void llmRelayExecutor.execute(data),
  subscribe: (channel, onEvent) => {
    const subscription = subscribeLlmRelayChannel(
      getConfigState()!.serverConfig!.agentGatewayUrl!,
      channel,
      onEvent,
    );
    return subscription.then((sub) => ({
      ...sub,
      close: () => {
        // The request is over: whatever it left running on this tab is moot.
        llmRelayExecutor.cancelOperation(channel);
        sub.close();
      },
    }));
  },
  userId: () => userProfileSelectors.userId(useUserStore.getState()),
  whenProvidersKnown: waitForProviderRuntimeState,
});

/**
 * `execAgent`'s `llmExecutor`: this client can run relayed LLM attempts for
 * the providers it has configured. The server still decides per provider
 * whether a call needs the device at all (`fetchOnClient`, a private base
 * URL). Within the `agent_llm_relay` rollout it declares every enabled
 * provider; outside it, local providers are declared on deployments that can
 * relay.
 */
export const buildLlmExecutorDeclaration = (): ExecAgentLlmExecutor | undefined => {
  const relayAll = isLlmRelayEnabled();
  if (!relayAll && !isLlmRelayDeploymentAvailable()) return;

  // The runtime state every chat surface loads (the full `aiProviderList` is
  // only fetched by the provider settings page).
  const providers = (getAiInfraStoreState().enabledAiProviders ?? [])
    .map((provider) => provider.id)
    .filter((provider) => relayAll || isLocalProvider(provider))
    .slice(0, 256);

  if (!relayAll && providers.length === 0) return;

  return {
    capabilities: [LLM_RELAY_CAPABILITY, CLIENT_LLM_WAIT_CAPABILITY],
    clientId: getLlmRelayClientId(),
    providers,
  };
};

/**
 * This client's executor declaration when it covers `provider`, i.e. it can
 * pick up a run parked in `waiting_for_client` for that provider.
 */
export const getLlmExecutorDeclarationFor = (
  provider: string | undefined,
): ExecAgentLlmExecutor | undefined => {
  if (!provider) return;
  const declaration = buildLlmExecutorDeclaration();
  return declaration?.providers.includes(provider) ? declaration : undefined;
};
