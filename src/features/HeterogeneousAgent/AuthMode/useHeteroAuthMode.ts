import { isDesktop } from '@lobechat/const';
import {
  isHeterogeneousProviderBindingSupported,
  isServerDefaultHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type { HeterogeneousApiConfig, HeterogeneousAuthMode } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { supportsHeterogeneousApiMode } from '@/features/HeterogeneousAgent/apiMode';
import { useProfileExecutionTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget';
import { useProviderBindingCompatibleProviders } from '@/features/HeterogeneousAgent/hooks/useProviderBinding';
import { resolveServerDefaultAgentModels } from '@/features/HeterogeneousAgent/modelPicker';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';

/**
 * How a CLI agent signs in — its own subscription login, or an API provider —
 * and everything the settings rows need to change it.
 *
 * `apiUnavailableReason` is set whenever API auth cannot run where this
 * caller's new topics run, so the switch can stay visible and say why instead
 * of disappearing.
 */
export const useHeteroAuthMode = (agentId: string, canEdit: boolean) => {
  const { t } = useTranslation('setting');
  const provider = useAgentStore(
    (s) => agentByIdSelectors.getAgencyConfigById(agentId)(s)?.heterogeneousProvider,
    isEqual,
  );
  const isWorkspaceAgent = useAgentStore(agentByIdSelectors.isWorkspaceAgentById(agentId));
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const { isPending, target } = useProfileExecutionTarget(agentId);

  const type = provider?.type ?? '';
  const supported = supportsHeterogeneousApiMode(type);
  const authMode: HeterogeneousAuthMode = provider?.authMode ?? 'subscription';
  const apiConfig = provider?.apiConfig;
  const localDesktop = isDesktop && !!provider && target === 'local';
  // Workspace agents are excluded even when the author could spawn them
  // locally: the binding UI would list workspace-scoped providers, but Desktop
  // main resolves the reference in the personal scope only (see
  // `selectRuntimeType`'s personal-scope guard). The deployment-default API
  // source is not a user-provider binding, so it stays available.
  const providersAvailable =
    localDesktop && !isWorkspaceAgent && isHeterogeneousProviderBindingSupported(type);
  const { modelsByProvider, providers } = useProviderBindingCompatibleProviders(type);

  const serverDefaultType = isServerDefaultHeterogeneousAgentType(type) ? type : undefined;
  const capabilityEnabled = localDesktop && !!serverDefaultType;
  const useFetchCapability = useAgentStore((s) => s.useFetchServerDefaultHeterogeneousCapability);
  const capabilitySync = useFetchCapability(capabilityEnabled);
  // The last confirmed capability paints at once; a failed background refresh
  // keeps it instead of turning into an error.
  const capability = useAgentStore(agentSelectors.heteroServerDefaultCapability);
  const serverDefaultLoading = capabilityEnabled && !capability && !capabilitySync.error;
  const serverDefaultModels =
    capabilityEnabled && capability?.enabled && serverDefaultType
      ? resolveServerDefaultAgentModels(capability.models, serverDefaultType)
      : [];
  const serverDefaultAvailable = serverDefaultModels.length > 0;

  const serverDefaultReason = (() => {
    if (!capabilityEnabled || serverDefaultLoading || serverDefaultAvailable) return;
    if (!capability) return t('heterogeneousStatus.apiMode.serverDefault.loadFailed');
    if (capability.enabled) return t('heterogeneousStatus.apiMode.serverDefault.unsupported');
    return t(
      capability.reason === 'disabled'
        ? 'heterogeneousStatus.apiMode.serverDefault.disabled'
        : 'heterogeneousStatus.apiMode.serverDefault.invalidConfiguration',
    );
  })();

  const serverDefaultSelected = apiConfig?.source === 'server-default';
  const boundProvider = apiConfig?.source === 'server-default' ? undefined : apiConfig;
  const apiAvailable = serverDefaultAvailable || providersAvailable;
  const apiUnavailableReason = (() => {
    if (isPending) return;
    if (!localDesktop) return t('heterogeneousStatus.apiMode.localOnly');
    if (authMode === 'api' && boundProvider && !providersAvailable)
      return t('heterogeneousStatus.apiMode.workspaceUnsupported');
    if (apiAvailable || serverDefaultLoading) return;
    return serverDefaultReason ?? t('heterogeneousStatus.apiMode.workspaceUnsupported');
  })();

  const save = async (patch: {
    apiConfig?: HeterogeneousApiConfig;
    authMode?: HeterogeneousAuthMode;
  }) => {
    if (!canEdit || !provider) return;
    await updateAgentConfigById(agentId, {
      agencyConfig: { heterogeneousProvider: { ...provider, ...patch } },
    });
  };

  const setAuthMode = async (next: HeterogeneousAuthMode) => {
    if (next === authMode || (next === 'api' && !apiAvailable)) return;
    if (next === 'subscription' || apiConfig) {
      await save({ authMode: next });
      return;
    }
    const firstProvider = providersAvailable ? providers[0] : undefined;
    const firstModel = firstProvider && modelsByProvider[firstProvider.id]?.[0];
    await save({
      apiConfig: serverDefaultModels[0]
        ? { model: serverDefaultModels[0].model, source: 'server-default' }
        : firstProvider && firstModel
          ? { model: firstModel.id, providerId: firstProvider.id }
          : undefined,
      authMode: next,
    });
  };

  const setApiConfig = (next: HeterogeneousApiConfig) => save({ apiConfig: next });

  const serverDefaultModel = serverDefaultSelected
    ? (serverDefaultModels.find(({ model }) => model === apiConfig.model) ?? serverDefaultModels[0])
        ?.model
    : undefined;
  // The deployment can retire the saved model: move on to one it still serves.
  const replacementModel =
    canEdit && authMode === 'api' && serverDefaultModel && serverDefaultModel !== apiConfig?.model
      ? serverDefaultModel
      : undefined;
  useEffect(() => {
    if (!replacementModel || !provider) return;
    void updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: {
          ...provider,
          apiConfig: { model: replacementModel, source: 'server-default' },
        },
      },
    });
  }, [agentId, provider, replacementModel, updateAgentConfigById]);

  return {
    apiAvailable,
    apiUnavailableReason,
    authMode,
    boundProvider,
    isLocalDesktop: localDesktop,
    modelsByProvider,
    providers,
    providersAvailable,
    retry: () => void capabilitySync.revalidate(),
    /** Retrying can change the answer: the deployment check itself failed or said no. */
    retryable: !!serverDefaultReason,
    serverDefaultAvailable,
    serverDefaultLoading,
    serverDefaultModel,
    serverDefaultModels,
    serverDefaultReason,
    serverDefaultSelected,
    setApiConfig,
    setAuthMode,
    supported,
    type,
  };
};
