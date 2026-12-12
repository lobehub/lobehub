import { useTranslation } from 'react-i18next';

import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import DensityMotion from './motions/DensityMotion';
import type { WhatsNewSlug } from './slugs';
import type { WhatsNewItem } from './types';

const compactDensityDefault: WhatsNewItem<WhatsNewSlug> = {
  isRelevant: (state) => state.settings.general?.interfaceDensity === undefined,
  Motion: DensityMotion,
  // Accounts created from December on started with compact density and never saw the old default.
  registeredBefore: Date.parse('2026-12-01T00:00:00+08:00'),
  slug: 'compact-density-default',
  useCopy: () => {
    const { t } = useTranslation('changelog');
    return {
      description: t('whatsNew.compactDensity.desc'),
      settingHint: t('whatsNew.compactDensity.settingHint'),
      settingLabel: t('whatsNew.compactDensity.setting'),
      title: t('whatsNew.compactDensity.title'),
    };
  },
  useToggle: () => {
    const density = useUserStore(userGeneralSettingsSelectors.interfaceDensity);
    const setSettings = useUserStore((s) => s.setSettings);
    return {
      checked: density === 'compact',
      onChange: (checked) =>
        void setSettings({ general: { interfaceDensity: checked ? 'compact' : 'loose' } }),
    };
  },
};

export const WHATS_NEW_ITEMS: WhatsNewItem<WhatsNewSlug>[] = [compactDensityDefault];
