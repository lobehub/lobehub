import { Select } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useGenerationConfigParam } from '@/store/image/slices/generationConfig/hooks';

/** Select cannot hold `null` as an option value, so auto travels as this key. */
const AUTO = 'auto';

/** How many layers a layer decomposition returns, the background included, or auto. */
const LayerCountSelect = memo(() => {
  const { t } = useTranslation('image');
  const { value, setValue, min, max } = useGenerationConfigParam('layerCount');

  const options = useMemo(() => {
    const counts =
      typeof min === 'number' && typeof max === 'number'
        ? Array.from({ length: max - min + 1 }, (_, index) => min + index)
        : [];

    return [
      { label: t('config.layerCount.auto'), value: AUTO },
      ...counts.map((count) => ({
        label: t('config.layerCount.option', { count }),
        value: String(count),
      })),
    ];
  }, [min, max, t]);

  return (
    <Select
      options={options}
      style={{ width: '100%' }}
      value={typeof value === 'number' ? String(value) : AUTO}
      onChange={(next: string) => setValue(next === AUTO ? null : Number(next))}
    />
  );
});

export default LayerCountSelect;
