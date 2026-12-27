import { useTranslation } from 'react-i18next';

import type { BusinessModelModeConfig } from '@/business/client/hooks/useBusinessAgentMode';
import { useBusinessModelModeConfig } from '@/business/client/hooks/useBusinessAgentMode';
import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { useAgentModelSelection } from '@/features/ChatInput/hooks/useAgentModelSelection';
import { resolveModelDisabledReason } from '@/features/ModelSwitchPanel/utils';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

interface ModelTarget {
  model: string;
  provider: string;
}

/**
 * - `inUse`: already the caller's model, nothing written.
 * - `switched`: the caller's model now is the target.
 * - `loading`: the Agent, its access, preference, or model guard is still
 *   loading (see `isReady`), nothing written.
 * - `locked`: the caller may not switch this Agent's model (see `lockTip`).
 * - `restricted`: target model is gated by the model list guard; the guard's
 *   restricted-click handler has been invoked, nothing written.
 * - `disabled`: target model cannot be picked here; the guard's disabled-click
 *   handler (if any) has been invoked, nothing written.
 * - `cancelled`: caller declined pre-selection confirmation
 *   (`onBeforeModelSelect` returned `false`), nothing written.
 * - `failed`: the write was rejected.
 */
export type HomeModelSwitchResult =
  'cancelled' | 'disabled' | 'failed' | 'inUse' | 'loading' | 'locked' | 'restricted' | 'switched';

/**
 * Switch the Home Agent's model from a Home entry point (new-model shortcuts,
 * model promos) through the same read/write path as the input's model trigger.
 *
 * A shared Workspace Agent such as the Workspace Inbox keeps a per-member model
 * override. Writing its Agent row instead would leave the trigger (and the chat
 * page) on the member's old model and repoint every other member's default.
 */
export const useHomeModelSwitch = (agentId: string | undefined) => {
  const selection = useAgentModelSelection(agentId ?? '');
  const isAgentLoaded = useAgentStore((s) => !!agentId && !!s.agentMap[agentId]);
  const applyBusinessModelModeConfig = useBusinessModelModeConfig();
  const guard = useBusinessModelListGuard();
  const { t } = useTranslation(['chat', 'setting']);

  // `selection` resolves from the loaded Agent row (whether the caller edits
  // the row or their own override); acting before it loads would pick the
  // wrong target. `canDisplayModel` settles once access and preference load,
  // and `guard.isReady` settles once model access rules are loaded.
  const isGuardReady = guard.isReady ?? true;
  const isReady = !!agentId && isAgentLoaded && selection.canDisplayModel && isGuardReady;
  // Same wording as the input's locked model trigger (`useModelLockTooltip`).
  const lockTip =
    selection.selectionLockReason === 'fixedByAgent'
      ? t('chat:input.modelFixedTip')
      : selection.selectionLockReason === 'useOnly'
        ? t('setting:permission.accessTag.useOnlyTip')
        : undefined;

  const isModelRestricted = (target: ModelTarget) =>
    Boolean(guard.isModelRestricted?.(target.model, target.provider));

  const getDisabledReason = (target: ModelTarget) =>
    resolveModelDisabledReason(
      {
        getDisabledReason: guard.getModelDisabledReason,
        isModelRestricted: guard.isModelRestricted,
      },
      target.model,
      target.provider,
    );

  const switchModel = async (target: ModelTarget): Promise<HomeModelSwitchResult> => {
    if (!agentId || !isReady) return 'loading';
    if (!selection.canSelectModel) return 'locked';

    // Check guard restrictions before `inUse` so a previously selected model
    // that is now restricted triggers the guard's handler instead of reporting
    // that it is ready to use.
    if (isModelRestricted(target)) {
      guard.onRestrictedModelClick?.(target.model, target.provider);
      return 'restricted';
    }

    if (getDisabledReason(target) || guard.isModelHidden?.(target.model, target.provider)) {
      guard.onDisabledModelClick?.(target.model, target.provider);
      return 'disabled';
    }

    // The model-mode side effect (e.g. leaving Agent mode) only applies to the
    // Agent row; a member override stores the model alone.
    const nextConfig: BusinessModelModeConfig = applyBusinessModelModeConfig(target);
    const shouldUpdateAgentMode =
      !selection.usesWorkspaceMemberSelection &&
      nextConfig.chatConfig?.enableAgentMode === false &&
      agentByIdSelectors.getAgentEnableModeById(agentId)(useAgentStore.getState());

    if (
      selection.model === target.model &&
      selection.provider === target.provider &&
      !shouldUpdateAgentMode
    )
      return 'inUse';

    if ((await guard.onBeforeModelSelect?.(target.model, target.provider)) === false) {
      return 'cancelled';
    }

    try {
      const switched = await selection.selectModel(target, {
        rethrow: true,
        showErrorMessage: false,
      });
      // `false` only when the preference was still settling.
      return switched ? 'switched' : 'loading';
    } catch {
      return 'failed';
    }
  };

  return {
    getDisabledReason,
    isModelRestricted,
    isReady,
    lockTip,
    model: selection.model,
    provider: selection.provider,
    switchModel,
  };
};
