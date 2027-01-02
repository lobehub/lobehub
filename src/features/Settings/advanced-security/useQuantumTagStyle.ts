import { toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import { deviceKeyService } from '@/services/deviceKey';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { type QuantumTagStyle, toQuantumTagStyle } from './quantumTagStyles';

/** How this user wants the tag to look, kept with the account for all their devices. */
export const useQuantumTagStyle = () => {
  const { t } = useTranslation('setting');
  const userId = useUserStore(userProfileSelectors.userId);
  const { data, isLoading, mutate } = useSWR(
    userId ? ['advanced-security-quantum-tag-style', userId] : null,
    deviceKeyService.getTagStyle,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const choose = async (style: QuantumTagStyle) => {
    try {
      await mutate(
        async () => {
          await deviceKeyService.setTagStyle(style);
          return style;
        },
        { optimisticData: style, revalidate: false, rollbackOnError: true },
      );
    } catch {
      toast.error(t('deviceSecurity.quantumResistant.saveFailed'));
    }
  };

  return { choose, loading: isLoading, style: toQuantumTagStyle(data) };
};
