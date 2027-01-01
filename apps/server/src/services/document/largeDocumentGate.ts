import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

/**
 * Whether large documents are on for this writer (runtime flag `large_document`,
 * off by default). On: bodies over the inline threshold go to S3 and a page the
 * collaboration room refuses falls back to single-writer editing. Off: bodies
 * stay in the database, as before.
 *
 * Never fails the write it gates: a flag that can't be read counts as off.
 */
export const isLargeDocumentEnabled = async (userId?: string | null): Promise<boolean> => {
  try {
    return (
      (await getServerFeatureFlagsStateFromRuntimeConfig(userId ?? undefined))
        .enableLargeDocument === true
    );
  } catch (error) {
    console.error('[Document] Failed to read the large_document feature flag:', error);
    return false;
  }
};
