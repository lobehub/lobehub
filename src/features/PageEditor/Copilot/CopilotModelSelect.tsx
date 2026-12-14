import { ActionIcon, Center, Flexbox, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, Settings2Icon } from 'lucide-react';
import { memo, useState } from 'react';

import { SkeletonBar } from '@/components/Skeleton';
import ActionPopover from '@/features/ChatInput/ActionBar/components/ActionPopover';
import { useModelLockTooltip } from '@/features/ChatInput/hooks/useModelLockTooltip';
import ModelSwitchPanel from '@/features/ModelSwitchPanel';
import ControlsForm from '@/features/ModelSwitchPanel/components/ControlsForm';
import { usePermission } from '@/hooks/usePermission';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import { useCopilotModel } from './useCopilotModel';

const styles = stylex.create({
  chevron: { color: cssVar.colorTextQuaternary },
  name: {
    overflow: 'hidden',
    maxWidth: '120px',
    fontSize: '12px',
    lineHeight: 1.3,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  trigger: {
    cursor: 'pointer',
    borderRadius: '6px',
    fontSize: '12px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
});

const CopilotModelSelect = memo(() => {
  const { allowed: canEdit } = usePermission('edit_own_content');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    canDisplayModel,
    canSelectModel,
    isModelLoading,
    model,
    provider,
    selectionLockReason,
    switchModel,
  } = useCopilotModel();

  const enabledModel = useAiInfraStore(aiModelSelectors.getEnabledModelById(model, provider));
  // Reasoning-family params are hidden below (hideReasoningParams), so gate on
  // the non-reasoning subset to avoid an empty popover for reasoning-only models
  const isModelHasExtendParams = useAiInfraStore(
    aiModelSelectors.isModelHasNonReasoningExtendParams(model, provider),
  );

  const displayName = enabledModel?.displayName || model;
  const lockTooltip = useModelLockTooltip(displayName, selectionLockReason);

  if (!canDisplayModel)
    return isModelLoading ? <SkeletonBar height={28} radius={6} width={96} /> : null;

  const trigger = (
    <Center
      horizontal
      className={stylex.props(styles.trigger).className}
      height={28}
      paddingInline={6}
      style={canSelectModel ? undefined : { cursor: 'not-allowed', opacity: 0.5 }}
    >
      <Flexbox horizontal align={'center'} gap={2}>
        <span {...stylex.props(styles.name)}>{displayName}</span>
        <ChevronDownIcon {...stylex.props(styles.chevron)} size="1em" />
      </Flexbox>
    </Center>
  );

  return (
    <Flexbox horizontal align={'center'}>
      {canSelectModel ? (
        <ModelSwitchPanel
          model={model}
          openOnHover={false}
          provider={provider}
          onModelChange={switchModel}
        >
          {trigger}
        </ModelSwitchPanel>
      ) : (
        <Tooltip title={lockTooltip ?? displayName}>{trigger}</Tooltip>
      )}
      {isModelHasExtendParams && (
        <ActionPopover
          minWidth={350}
          open={settingsOpen}
          placement={'topRight'}
          trigger={'click'}
          content={
            <ControlsForm
              hideReasoningParams
              disabled={!canEdit}
              model={model}
              provider={provider}
            />
          }
          onOpenChange={(open) => {
            if (!canEdit) return;

            setSettingsOpen(open);
          }}
        >
          <ActionIcon
            disabled={!canEdit}
            icon={Settings2Icon}
            size={{ blockSize: 28, size: 16 }}
            onClick={() => {
              if (!canEdit) return;

              setSettingsOpen(true);
            }}
          />
        </ActionPopover>
      )}
    </Flexbox>
  );
});

CopilotModelSelect.displayName = 'CopilotModelSelect';

export default CopilotModelSelect;
