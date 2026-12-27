/**
 * Credential cards in an ordinary conversation (`lh vault request` from an external agent's run).
 *
 * The run's agent names the environment variables it needs; the person who started the run saves
 * or allows them on the card, and the agent's next run in that conversation gets them in its
 * environment. Neither the request nor the allowance ever carries a value: only key names and the
 * vault entry each key resolved to when it was allowed.
 *
 * Both live on the topic (`metadata.credentialRequests`, `metadata.credentialAllowances`) and are
 * written only by the server's `vault` procedures, never by a topic metadata update.
 */

/** Most keys one card asks for. */
export const MAX_TOPIC_CREDENTIAL_KEYS = 10;

/** Most cards a conversation keeps; the oldest settled ones are dropped first. */
export const MAX_TOPIC_CREDENTIAL_REQUESTS = 20;

export type TopicCredentialRequestStatus = 'allowed' | 'dismissed' | 'pending' | 'revoked';

export interface TopicCredentialRequest {
  /** The agent that asked; only its runs in this conversation get the keys. */
  agentId: string;
  createdAt: string;
  id: string;
  /** Environment variable names, e.g. `GITHUB_TOKEN`. */
  keys: string[];
  /** The assistant message of the run that asked, where the card is drawn. */
  messageId?: string;
  operationId: string;
  reason?: string;
  /** The person who started the run; only they see and answer the card. */
  requesterId: string;
  /** Idempotency key of the run's call: a repeat returns this card. */
  requestKey: string;
  status: TopicCredentialRequestStatus;
  updatedAt?: string;
}

/** One key the requester allowed an agent to use in this conversation. */
export interface TopicCredentialAllowance {
  allowedAt: string;
  /** The vault entry the key resolved to when it was allowed. */
  credentialId: number;
  /** The card that allowed it. */
  requestId: string;
  /** The conversation it was given in; a copy of the topic's metadata elsewhere gives nothing. */
  topicId: string;
  /** Whose vault it resolves from; always the requester. */
  userId: string;
}

/** Allowed keys by agent id, then key. */
export type TopicCredentialAllowances = Record<string, Record<string, TopicCredentialAllowance>>;

/** The card the server posted, as `lh vault request` reports it. */
export interface TopicCredentialRequestResult {
  /** When the keys reach the agent: never this run, its next one in this conversation. */
  availability: 'next-run';
  /** The first of `keys`. */
  key: string;
  keys: string[];
  requestId: string;
}

/**
 * A topic's metadata without its credential cards and allowances, for a copy of the topic: they
 * belong to the conversation they were posted and given in.
 */
export const withoutTopicCredentials = <T extends Record<string, any> | null | undefined>(
  metadata: T,
): T => {
  if (!metadata) return metadata;
  const { credentialAllowances: _allowances, credentialRequests: _requests, ...rest } = metadata;
  return rest as T;
};
