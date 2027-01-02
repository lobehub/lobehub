import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

/**
 * Whether the context usage ring is worth showing. The composer stays quiet until context
 * pressure is real, unless the Lab preference asks for the usage at all times.
 */
export const useShowContextUsage = (totalToken: number, maxTokens: number): boolean => {
  const alwaysShow = useUserStore(labPreferSelectors.showContextUsage);

  return alwaysShow || maxTokens <= 0 || totalToken / maxTokens > 0.5;
};
