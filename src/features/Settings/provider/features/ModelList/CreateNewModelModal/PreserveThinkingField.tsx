import { Checkbox, Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import AsyncError from '@/components/AsyncError';

import { usePreserveThinkingField } from './usePreserveThinkingField';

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
    const { checked, disabled, loadError, retry, retrying } = usePreserveThinkingField(
      modelId,
      provider,
      value,
    );

    return (
      <Flexbox align={'flex-end'}>
        <Checkbox checked={checked} disabled={disabled} onChange={onChange} />
        {!!loadError && (
          <AsyncError
            align={'start'}
            error={loadError}
            retrying={retrying}
            variant={'inline'}
            onRetry={() => void retry()}
          />
        )}
      </Flexbox>
    );
  },
);

PreserveThinkingField.displayName = 'PreserveThinkingField';

export default PreserveThinkingField;
