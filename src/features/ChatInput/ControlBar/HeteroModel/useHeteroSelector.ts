import type {
  HeterogeneousAgentMode,
  HeterogeneousProviderConfig,
  HeterogeneousReasoningEffort,
  HeterogeneousSpeedMode,
  HeterogeneousTopicPin,
  HeteroSelection,
  HeteroSelectorCapability,
  ListHeterogeneousAgentModelsParams,
} from '@lobechat/types';
import { applyHeteroSelection } from '@lobechat/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { buildSelectorView, resolveModelSwitchSelection } from './selectorView';
import { useTargetModelCatalog } from './useTargetModelCatalog';

export interface UseHeteroSelectorParams {
  agentId?: string;
  capability: HeteroSelectorCapability;
  /**
   * Also load a catalog model list: the creative selector lists models itself,
   * while the simple menu leaves that to `ModelCatalogSelector`.
   */
  listCatalogModels?: boolean;
  modelLocked?: string;
  open: boolean;
  patch: (selection: HeteroSelection) => Promise<void>;
  provider: HeterogeneousProviderConfig;
  topicPin?: HeterogeneousTopicPin;
  topicScoped?: boolean;
}

/** The view and the pick handler both heterogeneous selector styles render from. */
export const useHeteroSelector = ({
  agentId,
  capability,
  listCatalogModels = false,
  modelLocked,
  open,
  patch,
  provider,
  topicPin,
  topicScoped,
}: UseHeteroSelectorParams) => {
  const { t } = useTranslation('chat');
  const { data, isLoading } = useTargetModelCatalog({
    agentId,
    enabled:
      !!capability.speed ||
      provider.type === 'antigravity' ||
      (listCatalogModels && capability.model?.source === 'catalog'),
    open,
    type: provider.type as ListHeterogeneousAgentModelsParams['type'],
  });
  const models = data?.models;

  /**
   * Picks not yet saved, layered over the stored config. After a save lands the
   * store applies its reply and refetches the config; a pick made meanwhile would
   * otherwise be overwritten by that older value and snap back. Saves run one at
   * a time, each carrying every pick of the burst, so a stale base cannot drop one.
   */
  const [unsaved, setUnsaved] = useState<HeteroSelection>();
  const queue = useRef<{ next?: HeteroSelection; overlay?: HeteroSelection; running: boolean }>({
    running: false,
  });
  const latestPatch = useRef(patch);
  latestPatch.current = patch;

  const shownProvider = useMemo(
    () => (unsaved ? { ...provider, ...applyHeteroSelection(provider, unsaved) } : provider),
    [provider, unsaved],
  );

  const flush = useCallback(async () => {
    const state = queue.current;
    if (state.running || !state.next) return;
    state.running = true;
    const selection = state.next;
    state.next = undefined;
    try {
      await latestPatch.current(selection);
    } catch {
      // The store reports a failed save; the stored value shows again below.
    } finally {
      state.running = false;
      if (state.next) void flush();
      else {
        // Every pick has landed, reply and refetch included: show the store again.
        state.overlay = undefined;
        setUnsaved(undefined);
      }
    }
  }, []);

  const write = useCallback(
    (selection: HeteroSelection) => {
      const state = queue.current;
      state.overlay = { ...state.overlay, ...selection };
      state.next = state.overlay;
      setUnsaved(state.overlay);
      void flush();
    },
    [flush],
  );

  // A different Agent or topic starts clean.
  useEffect(
    () => () => {
      queue.current = { running: false };
    },
    [agentId],
  );

  const view = useMemo(
    () =>
      buildSelectorView({
        capability,
        modelLocked,
        models,
        provider: shownProvider,
        t,
        topicPin,
        topicScoped,
      }),
    [capability, modelLocked, models, shownProvider, t, topicPin, topicScoped],
  );

  const select = useCallback(
    (key: string, value: string) => {
      if (key === 'model' && modelLocked) return;
      if (key === 'model' && capability.model) {
        const selection = resolveModelSwitchSelection({
          capability: { ...capability, model: capability.model },
          effort: view.legacyEffort ?? capability.effort?.resolve(shownProvider),
          models: models ?? [],
          speed: view.speed,
          value,
        });
        return write(view.legacyEffort ? { effort: view.legacyEffort, ...selection } : selection);
      }

      if (key === 'mode') return write({ mode: value as HeterogeneousAgentMode });
      if (key === 'speed') return write({ speed: value as HeterogeneousSpeedMode });

      write({
        effort: value as HeterogeneousReasoningEffort,
        ...(view.legacyEffort ? { model: view.model } : {}),
      });
    },
    [
      capability,
      modelLocked,
      models,
      shownProvider,
      view.legacyEffort,
      view.model,
      view.speed,
      write,
    ],
  );

  return { isLoading, models, select, view };
};
