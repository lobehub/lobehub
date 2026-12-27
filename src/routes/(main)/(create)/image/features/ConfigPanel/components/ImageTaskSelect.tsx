import { Select } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useGenerationConfigParam } from '@/store/image/slices/generationConfig/hooks';

const LABELED_TASKS = new Set(['generate', 'layers']);

/** Chooses between a normal generation and splitting the reference image into layers. */
const ImageTaskSelect = memo(() => {
  const { t } = useTranslation('image');
  const { value, setValue, enumValues } = useGenerationConfigParam('imageTask');

  const options =
    enumValues?.map((task) => ({
      label: LABELED_TASKS.has(task)
        ? t(`config.imageTask.options.${task as 'generate' | 'layers'}`)
        : task,
      value: task,
    })) ?? [];

  return <Select options={options} style={{ width: '100%' }} value={value} onChange={setValue} />;
});

export default ImageTaskSelect;
