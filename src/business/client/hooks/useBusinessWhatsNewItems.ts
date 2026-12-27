import type { WhatsNewItemsResult } from '@/features/WhatsNew/types';

const EMPTY_RESULT: WhatsNewItemsResult = { items: [], ready: true };

/**
 * Extension hook for additional What's New modal items.
 * Returns `{ items: [], ready: true }` by default.
 */
export const useBusinessWhatsNewItems = (): WhatsNewItemsResult => EMPTY_RESULT;
