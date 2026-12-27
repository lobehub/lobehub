import { mutate, useClientDataSWR } from '@/libs/swr';
import { vaultService } from '@/services/vault';

export const TOPIC_CREDENTIAL_REQUESTS_SWR_KEY = 'vault/topicCredentialRequests';

/**
 * The caller's own credential cards in a conversation. Every assistant message of it asks with the
 * same key, so one fetch serves them all.
 */
export const useTopicCredentialRequests = (topicId?: string | null) =>
  useClientDataSWR(
    topicId ? [TOPIC_CREDENTIAL_REQUESTS_SWR_KEY, topicId] : null,
    () => vaultService.listCredentialRequests(topicId!),
    { dedupingInterval: 5000, revalidateOnFocus: false },
  );

/** Refetch a conversation's cards, e.g. when a run tells the client it wrote one. */
export const refreshTopicCredentialRequests = (topicId?: string | null) =>
  mutate(
    (key: unknown) =>
      Array.isArray(key) &&
      key[0] === TOPIC_CREDENTIAL_REQUESTS_SWR_KEY &&
      (!topicId || key.includes(topicId)),
  );
