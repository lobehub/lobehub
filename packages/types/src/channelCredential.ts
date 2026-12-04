import type { ChannelMessageMetadata } from './channel';

/** Bounds of the credentials attached to one message (`metadata.credentials`). */
export const CHANNEL_CREDENTIAL_LIMITS = {
  count: 20,
  keyLength: 100,
  nameLength: 255,
} as const;

/**
 * A saved credential the sender attached to a message, by reference: the message never holds its
 * value. The text names it as inline code. Text alone grants nothing, since anyone can type or paste
 * it; only this reference lets the Agents answering that message use the credential.
 */
export interface ChannelMessageCredential {
  key: string;
  name: string;
}

/** `metadata.credentials` of a message; empty for anything malformed. */
export const channelMessageCredentials = (
  metadata: ChannelMessageMetadata | null | undefined,
): ChannelMessageCredential[] => {
  const credentials = metadata?.credentials;
  if (!Array.isArray(credentials)) return [];
  return credentials
    .filter(
      (item): item is ChannelMessageCredential =>
        typeof item?.key === 'string' && !!item.key && typeof item.name === 'string',
    )
    .slice(0, CHANNEL_CREDENTIAL_LIMITS.count)
    .map(({ key, name }) => ({ key, name }));
};
