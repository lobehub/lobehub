import { isPageVisible } from '@/utils/client/pageVisibility';

export type GreetingKey = 'afternoon' | 'evening' | 'morning';

export const getGreetingKey = (hour: number): GreetingKey => {
  if (hour < 6) return 'evening';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
};

export const getGreetingSnapshot = (): GreetingKey => getGreetingKey(new Date().getHours());

/**
 * Lets `useSyncExternalStore` re-read the snapshot when the page becomes visible, so a greeting
 * rendered last night does not stay on screen the next morning.
 */
export const subscribeGreetingSnapshot = (onStoreChange: () => void): (() => void) => {
  const handleVisibilityChange = () => {
    if (isPageVisible()) onStoreChange();
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);

  return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
};
