import { refreshTopicCredentialRequests } from '@/hooks/useTopicCredentialRequests';

/**
 * A `notify_update` event: a remote hetero agent (openclaw / hermes) wrote a message to the DB via
 * `lh notify`, or an external run posted a credential card in the conversation
 * (`lh vault request`, `data.credentialRequest`). The DB is the source of truth — just refresh
 * what changed.
 */
export const refreshAfterNotify = async (
  data: unknown,
  topicId: string | null | undefined,
  refreshMessagesFromDb: () => Promise<unknown>,
) => {
  await refreshMessagesFromDb().catch(console.error);
  if ((data as { credentialRequest?: unknown } | undefined)?.credentialRequest)
    await refreshTopicCredentialRequests(topicId).catch(console.error);
};
