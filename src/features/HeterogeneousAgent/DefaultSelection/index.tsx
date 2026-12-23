'use client';

import type { HeteroSelection, ListHeterogeneousAgentModelsParams } from '@lobechat/types';
import { applyHeteroSelection } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import { memo, useCallback } from 'react';

import { ModelCatalogSelector } from '@/features/ChatInput/ControlBar/HeteroModel/ModelCatalogSelector';
import SelectorMenu from '@/features/ChatInput/ControlBar/HeteroModel/SelectorMenu';
import { createStore, Provider } from '@/features/ChatInput/store';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

import { resolveDefaultSelectionShape } from './shape';

interface HeteroDefaultSelectionProps {
  agentId: string;
  canEdit: boolean;
  /** Why the defaults are read-only, shown on hover. */
  readOnlyReason?: string;
}

/**
 * The model / reasoning / speed / mode a heterogeneous Agent's new conversations
 * start with. It edits the same Agent default the composer of a new conversation
 * edits, with the same selector, so both read and write one value.
 */
const DefaultSelectionInner = memo<HeteroDefaultSelectionProps>(
  ({ agentId, canEdit, readOnlyReason }) => {
    const provider = useAgentStore(
      (s) => agentByIdSelectors.getAgencyConfigById(agentId)(s)?.heterogeneousProvider,
      isEqual,
    );
    const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);

    const patch = useCallback(
      async (selection: HeteroSelection) => {
        if (!canEdit || !provider) return;
        await updateAgentConfigById(agentId, {
          agencyConfig: {
            heterogeneousProvider: applyHeteroSelection(provider, selection),
          },
        });
      },
      [agentId, canEdit, provider, updateAgentConfigById],
    );

    const shape = resolveDefaultSelectionShape(provider);
    if (!provider || shape.kind === 'none') return null;

    return shape.kind === 'catalog' ? (
      <ModelCatalogSelector
        agentId={agentId}
        disabled={!canEdit}
        model={shape.capability.model.resolve(provider)}
        permissionReason={readOnlyReason}
        type={provider.type as ListHeterogeneousAgentModelsParams['type']}
        onSelect={(value) => void patch({ model: value })}
      />
    ) : (
      <SelectorMenu
        agentId={agentId}
        capability={shape.capability}
        disabled={!canEdit}
        patch={patch}
        permissionReason={readOnlyReason}
        provider={provider}
      />
    );
  },
);

DefaultSelectionInner.displayName = 'HeteroDefaultSelectionInner';

/** Whether this Agent's runtime has anything to pick as a default. */
export const useHasHeteroDefaultSelection = (agentId: string): boolean =>
  useAgentStore(
    (s) =>
      resolveDefaultSelectionShape(
        agentByIdSelectors.getAgencyConfigById(agentId)(s)?.heterogeneousProvider,
      ).kind !== 'none',
  );

// The selector reads its agent and conversation from a composer store; here
// there is no conversation, so picks write the Agent default.
const HeteroDefaultSelection = memo<HeteroDefaultSelectionProps>((props) => (
  <Provider
    createStore={() => createStore({ agentId: props.agentId, topicId: null })}
    key={props.agentId}
  >
    <DefaultSelectionInner {...props} />
  </Provider>
));

HeteroDefaultSelection.displayName = 'HeteroDefaultSelection';

export default HeteroDefaultSelection;
