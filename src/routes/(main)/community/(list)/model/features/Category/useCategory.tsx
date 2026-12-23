import { uniqBy } from 'es-toolkit/compat';
import { LayoutPanelTopIcon } from 'lucide-react';
import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

export const useCategory = () => {
  const { t } = useTranslation('discover');
  // Re-render once the desktop app learns the server mode, which picks the provider list.
  useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);
  const providers = getDefaultModelProviderList();

  const items = useMemo(
    () =>
      uniqBy(providers, (item) => item.id).map((item) => {
        return {
          icon: <ProviderIcon provider={item.id} size={ICON_SIZE.sm} type={'mono'} />,
          key: item.id,
          label: item.name,
        };
      }),
    [providers],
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
