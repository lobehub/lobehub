import { Segmented } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

type PreserveThinkingChoice = 'follow' | 'off' | 'on';

interface PreserveThinkingSegmentedProps {
  disabled?: boolean;
  /** The main agent's own choice, which its sub-agent follows ahead of the model's setting. */
  inheritedFromAgent?: boolean | null;
  model: string;
  /** `null` clears the choice; `undefined` would be dropped by the partial config update. */
  onChange?: (value: boolean | null) => void;
  provider: string;
  value?: boolean | null;
}

/**
 * An agent's own say on replaying historical reasoning. A plain switch could set
 * it but never hand it back to the model's setting, so "follow" is a choice too
 * and names the value it currently resolves to.
 */
const PreserveThinkingSegmented = memo<PreserveThinkingSegmentedProps>(
  ({ disabled, inheritedFromAgent, model, onChange, provider, value }) => {
    const { t } = useTranslation('chat');
    const modelEnabled = useAiInfraStore(
      aiModelSelectors.isModelPreserveThinkingEnabled(model, provider),
    );
    const onOff = (enabled: boolean) =>
      enabled ? t('extendParams.preserveThinking.on') : t('extendParams.preserveThinking.off');

    const followLabel =
      typeof inheritedFromAgent === 'boolean'
        ? t('extendParams.preserveThinking.followAgent', { value: onOff(inheritedFromAgent) })
        : t('extendParams.preserveThinking.followModel', { value: onOff(modelEnabled) });

    return (
      <Segmented<PreserveThinkingChoice>
        block
        disabled={disabled}
        size={'small'}
        value={typeof value === 'boolean' ? (value ? 'on' : 'off') : 'follow'}
        options={[
          { label: followLabel, value: 'follow' },
          { label: onOff(true), value: 'on' },
          { label: onOff(false), value: 'off' },
        ]}
        onChange={(choice) => onChange?.(choice === 'follow' ? null : choice === 'on')}
      />
    );
  },
);

PreserveThinkingSegmented.displayName = 'PreserveThinkingSegmented';

export default PreserveThinkingSegmented;
