'use client';

import { Select, Tooltip } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useReasoningEffortControl } from '@/features/ChatInput/hooks/useReasoningEffortControl';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

interface ReasoningEffortSelectProps {
  disabled?: boolean;
  model: string;
  provider: string;
}

/**
 * Whether `ReasoningEffortSelect` has any reasoning effort or mode control to
 * render for this model. Callers wrapping it in a labeled form row should gate
 * the row on this hook so models without reasoning controls (such as Auto mode)
 * do not leave an empty row.
 */
export const useHasReasoningEffortSelect = (model?: string, provider?: string): boolean => {
  const hasReasoningControls = useAiInfraStore(
    aiModelSelectors.isModelHasReasoningControls(model ?? '', provider ?? ''),
  );

  return Boolean(model && provider && hasReasoningControls);
};

/**
 * Default reasoning effort / mode for the agent's model, shown next to the
 * model picker on the Agent Profile page.
 *
 * Deliberately NOT an agent-level setting: the value is the user's per-model
 * default (`useReasoningEffortControl` without a topic), the same one the chat
 * input edits for a new conversation and that every new topic snapshots. The
 * profile page is simply the natural place to see "what effort will a new
 * topic with this agent start at", so the hint spells out the shared scope.
 */
const ReasoningEffortSelect = memo<ReasoningEffortSelectProps>(({ disabled, model, provider }) => {
  const { t } = useTranslation(['setting', 'chat']);
  const {
    effortLevels,
    effortValue,
    hasEffort,
    hasReasoningMode,
    hasReasoningParams,
    modeLevels,
    modeValue,
    select,
    updating,
  } = useReasoningEffortControl(model, provider);

  // The chat input warms this config through ReasoningConfigLoader; the
  // profile page has no ChatInputProvider, so fetch it here.
  const useFetchAiModelReasoningConfig = useAiInfraStore((s) => s.useFetchAiModelReasoningConfig);
  useFetchAiModelReasoningConfig(
    hasReasoningParams ? model : undefined,
    hasReasoningParams ? provider : undefined,
  );

  if (!hasReasoningParams) return null;

  return (
    <Tooltip title={t('settingAgent.runtimeConfig.reasoningEffortHint', { ns: 'setting' })}>
      <div style={{ display: 'flex', gap: 8 }}>
        {hasEffort && (
          <Select
            disabled={disabled || updating}
            placeholder={t('reasoningEffort.title', { ns: 'chat' })}
            popupMatchSelectWidth={false}
            value={effortValue}
            options={effortLevels.map((level) => ({
              label: t(`reasoningEffort.levels.${level}`, { ns: 'chat' }),
              value: level,
            }))}
            onChange={(value) => {
              if (typeof value === 'string')
                select({ reasoningEffort: value as typeof effortValue });
            }}
          />
        )}
        {hasReasoningMode && (
          <Select
            disabled={disabled || updating}
            popupMatchSelectWidth={false}
            value={modeValue}
            options={modeLevels.map((mode) => ({
              label: t(`reasoningEffort.mode.${mode}`, { ns: 'chat' }),
              value: mode,
            }))}
            onChange={(value) => {
              if (typeof value === 'string') select({ reasoningMode: value as typeof modeValue });
            }}
          />
        )}
      </div>
    </Tooltip>
  );
});

ReasoningEffortSelect.displayName = 'ReasoningEffortSelect';

export default ReasoningEffortSelect;
