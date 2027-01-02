'use client';

import type { ListHeterogeneousAgentModelsParams } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { usePermission } from '@/hooks/usePermission';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import { useAgentModelSelection } from '../../hooks/useAgentModelSelection';
import CreativeSelector from './CreativeSelector';
import { ModelCatalogSelector } from './ModelCatalogSelector';
import SelectorMenu from './SelectorMenu';
import { resolveSelectorShape } from './selectorView';
import { useEffectiveHeteroProvider } from './useEffectiveHeteroProvider';
import type { HeteroMemberSelection } from './useHeteroProviderPatch';
import { useHeteroProviderPatch } from './useHeteroProviderPatch';

const HeteroModel = memo(() => {
  const { t } = useTranslation('chat');
  const { agentId, effectiveProvider, provider, topicId, topicPin } = useEffectiveHeteroProvider();
  const { reason } = usePermission('create_content');
  const selectorStyle = useUserStore(userGeneralSettingsSelectors.heteroModelSelectorStyle);
  // Same rules as a native Agent's model trigger: a member of a shared Workspace
  // Agent picks their own model (when its policy allows), a manager edits the
  // Agent default. See `useAgentModelSelection`.
  const selection = useAgentModelSelection(agentId);
  const isMember = selection.usesWorkspaceMemberSelection;
  const canSelectMemberModel = isMember && selection.selectionPolicy === 'member';
  const enabled = isMember ? selection.canDisplayModel : selection.canSelectModel;
  const { selectModel } = selection;
  const member = useMemo<HeteroMemberSelection | undefined>(
    () => (isMember ? { canSelectModel: canSelectMemberModel, selectModel } : undefined),
    [canSelectMemberModel, isMember, selectModel],
  );
  const modelLocked = isMember && !canSelectMemberModel ? t('input.modelFixedTip') : undefined;
  const patch = useHeteroProviderPatch({ agentId, enabled, member, provider });
  // A member's picks before the first send stay with the conversation they start.
  const topicScoped = !!topicId || isMember;

  const shape = resolveSelectorShape(effectiveProvider, enabled, {
    member: isMember,
    modelLocked: !!modelLocked,
  });

  if (shape.kind === 'none' || !effectiveProvider) return null;

  if (shape.kind === 'catalog')
    return (
      <ModelCatalogSelector
        agentId={agentId}
        disabled={false}
        model={shape.capability.model.resolve(effectiveProvider)}
        permissionReason={reason}
        type={effectiveProvider.type as ListHeterogeneousAgentModelsParams['type']}
        onSelect={(value) => void patch({ model: value })}
      />
    );

  // The dial needs a reasoning effort to turn; agents without one keep the menu.
  const Selector =
    selectorStyle === 'advanced' && shape.capability.effort ? CreativeSelector : SelectorMenu;

  return (
    <Selector
      agentId={agentId}
      capability={shape.capability}
      modelLocked={modelLocked}
      patch={patch}
      permissionReason={reason}
      provider={effectiveProvider}
      topicPin={topicPin}
      topicScoped={topicScoped}
    />
  );
});

HeteroModel.displayName = 'HeteroModel';

export default HeteroModel;
