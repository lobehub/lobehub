import { Alert, Popover, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { AGENT_SHARE_ALLOWED_PROVIDERS } from '@/business/agent-share';
import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { useAgentShareSupported } from '@/business/client/useAgentShareSupported';
import { SkeletonBar } from '@/components/Skeleton';
import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import { resolveModelDisabledReason } from '@/features/ModelSwitchPanel/utils';
import { useEnabledChatModels } from '@/hooks/useEnabledChatModels';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import SelectorTrigger from '../../components/SelectorTrigger';
import { useAgentId } from '../../hooks/useAgentId';
import { useAgentModelSelection } from '../../hooks/useAgentModelSelection';
import { useModelLockTooltip } from '../../hooks/useModelLockTooltip';
import { useReasoningEffortControl } from '../../hooks/useReasoningEffortControl';
import { useActionBarContext } from '../context';
import PreserveThinkingBar from './PreserveThinkingBar';
import ReasoningEffortBar from './ReasoningEffortBar';
import { useTopicModelSwitch } from './useTopicModelSwitch';

const styles = stylex.create({
  lockNote: {
    paddingBlockStart: '10px',
    paddingInline: '12px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  lockedPopup: { width: '320px' },
});

const ModelSwitch = memo(() => {
  const { t } = useTranslation(['chat', 'agent']);
  const { dropdownPlacement } = useActionBarContext();
  const agentId = useAgentId();
  const selection = useAgentModelSelection(agentId);
  const { canDisplayModel, canSelectModel, isModelLoading, selectionLockReason } = selection;
  // The composer topic's pin when present, else the agent selection; a switch
  // pins that topic, otherwise updates the agent.
  const {
    model,
    provider,
    switchModel: handleModelChange,
    topicId,
  } = useTopicModelSwitch(selection);
  const { isShared } = useAgentShareSupported(agentId);
  const shareModelExempt = useAgentStore(
    agentByIdSelectors.isAgentShareModelRestrictionExemptById(agentId),
  );
  const chatModels = useEnabledChatModels();
  const enabledList =
    !topicId && isShared && AGENT_SHARE_ALLOWED_PROVIDERS && !shareModelExempt
      ? chatModels.filter((item) => AGENT_SHARE_ALLOWED_PROVIDERS?.includes(item.id))
      : undefined;
  const modelNotice = enabledList ? (
    <Alert
      showIcon
      description={t('share.settings.modelRestriction.description', { ns: 'agent' })}
      title={t('share.settings.modelRestriction.title', { ns: 'agent' })}
      type={'info'}
    />
  ) : undefined;
  const enabledModel = useAiInfraStore(aiModelSelectors.getEnabledModelById(model, provider));
  const displayName = enabledModel?.displayName || model;
  const lockTooltip = useModelLockTooltip(displayName, selectionLockReason);
  // The selected model may be one the viewer can no longer run (e.g. a workspace admin
  // lowered their tier): the chip says why, the way the panel row does.
  // Same precedence as the panel row: a restricted model shows its upsell, not a lock.
  const { getModelDisabledReason, isModelRestricted } = useBusinessModelListGuard();
  const disabledReason = resolveModelDisabledReason(
    { getDisabledReason: getModelDisabledReason, isModelRestricted },
    model,
    provider,
  );
  // Reasoning effort rides along with the model trigger instead of claiming a
  // second action slot. Like the model, it pins to the composer's topic when
  // there is one and edits the user's per-model default otherwise.
  const effort = useReasoningEffortControl(model, provider, topicId ?? undefined);
  const hasPreserveThinking = useAiInfraStore(
    aiModelSelectors.isModelHasPreserveThinking(model, provider),
  );
  const hasModelSettings = effort.hasReasoningParams || hasPreserveThinking;
  // A pinned model still opens the menu when it has settings to change there.
  const interactive = canSelectModel || hasModelSettings;

  // Both current values on one chip, the way the heterogeneous selector reads:
  // "GPT-5.6 Sol 中". The effort half is dropped for models without one; the
  // chip keeps the two halves apart so the effort is never ellipsised away.
  const effortLabel = effort.effortValue
    ? t(`reasoningEffort.levels.${effort.effortValue}`)
    : undefined;
  const triggerText = effortLabel ? `${displayName} ${effortLabel}` : displayName;

  const trigger = (
    <SelectorTrigger
      aria-disabled={!interactive}
      ariaLabel={triggerText}
      disabledReason={disabledReason}
      // A locked chip carries one tooltip that names the lock and this reason together.
      disabledReasonTooltip={interactive}
      secondaryText={effortLabel}
      text={displayName}
      {...(interactive ? {} : { style: { cursor: 'default' } })}
    />
  );

  // Hold the chip's footprint while access or the caller's preference loads, so
  // the trigger neither vanishes nor shifts the action bar when it resolves.
  if (!canDisplayModel)
    return isModelLoading ? <SkeletonBar height={28} radius={6} width={96} /> : null;

  // The selected model's settings sit in the model panel's footer, so the chip opens one
  // surface for all of them. The effort is keyed by model: a level held while dragging
  // must not carry over to another model's levels.
  const settingsBar = hasModelSettings ? (
    <>
      {effort.hasReasoningParams && (
        <ReasoningEffortBar effort={effort} key={`${provider}/${model}`} />
      )}
      {hasPreserveThinking && (
        <PreserveThinkingBar agentId={agentId} model={model} provider={provider} />
      )}
    </>
  ) : undefined;

  // Locked: say which model is pinned AND why it can't be changed here — the
  // bare model name used to leave the inert chip unexplained.
  const lockText = disabledReason
    ? [lockTooltip ?? displayName, disabledReason].join(' · ')
    : (lockTooltip ?? displayName);

  if (!canSelectModel)
    // These settings stay the user's to change, so a pinned model with any opens just
    // the footer, under the same lock note the tooltip gives.
    return settingsBar ? (
      <Popover
        arrow={false}
        placement={dropdownPlacement ?? 'topRight'}
        styles={{ content: { padding: 0 } }}
        trigger={'click'}
        content={
          <div {...stylex.props(styles.lockedPopup)}>
            <div {...stylex.props(styles.lockNote)}>{lockText}</div>
            {settingsBar}
          </div>
        }
      >
        {trigger}
      </Popover>
    ) : (
      <Tooltip title={lockText}>{trigger}</Tooltip>
    );

  return (
    <ModelSwitchPanel
      // The row's own label reads the user-level default; a topic pin overrides it.
      activeSecondaryText={effortLabel}
      enabledList={enabledList}
      footer={settingsBar}
      model={model}
      notice={modelNotice}
      openOnHover={false}
      placement={dropdownPlacement ?? 'topRight'}
      provider={provider}
      onModelChange={handleModelChange}
    >
      {trigger}
    </ModelSwitchPanel>
  );
});

ModelSwitch.displayName = 'ModelSwitch';

export default ModelSwitch;
