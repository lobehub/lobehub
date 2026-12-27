import { Checkbox } from '@lobehub/ui';
import { memo } from 'react';

import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

interface DropMismatchedThinkingFieldProps {
  modelId: string;
  onChange?: (value: boolean) => void;
  provider: string;
  /** Unset until the user changes it; the saved value shows until then. */
  value?: boolean;
}

/** Shown under `PreserveThinkingField`, which loads the saved config both of them read. */
const DropMismatchedThinkingField = memo<DropMismatchedThinkingFieldProps>(
  ({ modelId, onChange, provider, value }) => {
    const saved = useAiInfraStore(
      aiModelSelectors.isModelDropMismatchedThinkingEnabled(modelId, provider),
    );

    // Until the saved config arrives, "on" is only the default and may not be the user's choice.
    const isLoaded = useAiInfraStore(
      aiModelSelectors.isModelReasoningConfigLoaded(modelId, provider),
    );

    return <Checkbox checked={value ?? saved} disabled={!isLoaded} onChange={onChange} />;
  },
);

DropMismatchedThinkingField.displayName = 'DropMismatchedThinkingField';

export default DropMismatchedThinkingField;
