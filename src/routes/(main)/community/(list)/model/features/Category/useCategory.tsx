import { uniqBy } from 'es-toolkit/compat';
import { LayoutPanelTopIcon } from 'lucide-react';
import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderIcon } from '@/components/LobeIcons';

export const useCategory = () => {
  const { t } = useTranslation('discover');

  const items = useMemo(
    () =>
      uniqBy(getDefaultModelProviderList(), (item) => item.id).map((item) => {
        return {
          icon: <ProviderIcon provider={item.id} size={18} type={'mono'} />,
          key: item.id,
          label: item.name,
        };
      }),
    [],
  );

  return useMemo(
    () => [
      {
        icon: LayoutPanelTopIcon,
        key: 'all',
        label: t('mcp.categories.all.name'),
      },
      ...items,
    ],
    [t, items],
  );
};

export const useCategoryItem = (key?: string) => {
  const items = useCategory();
  if (!key) return;
  return items.find((item) => item.key === key);
};
