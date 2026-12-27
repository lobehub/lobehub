import { Checkbox } from '@lobehub/ui';
import { memo } from 'react';

import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

interface PreserveThinkingFieldProps {
  modelId: string;
  onChange?: (value: boolean) => void;
  provider: string;
  /** Unset until the user changes it; the saved value shows until then. */
  value?: boolean;
}

/**
 * The user's own choice for this model, stored apart from the model row
 * (personal scope), so the form only carries it once it was changed.
 */
const PreserveThinkingField = memo<PreserveThinkingFieldProps>(
  ({ modelId, onChange, provider, value }) => {
    const useFetchAiModelReasoningConfig = useAiInfraStore((s) => s.useFetchAiModelReasoningConfig);
    useFetchAiModelReasoningConfig(modelId, provider);
    const saved = useAiInfraStore(
      aiModelSelectors.isModelPreserveThinkingEnabled(modelId, provider),
    );

    // Until the saved choice arrives, `saved` is only the default.
    const loaded = useAiInfraStore(
      aiModelSelectors.isModelReasoningConfigLoaded(modelId, provider),
    );

    return <Checkbox checked={value ?? (loaded && saved)} disabled={!loaded} onChange={onChange} />;
  },
);

PreserveThinkingField.displayName = 'PreserveThinkingField';

export default PreserveThinkingField;
