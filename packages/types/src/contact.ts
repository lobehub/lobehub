/**
 * Address book: people who accepted each other's contact request, and other people's Agents
 * added through their share link. Own Agents are not stored here; clients list them from the
 * Agent list as before.
 */
export const CONTACT_TYPES = ['user', 'agent'] as const;
export type ContactType = (typeof CONTACT_TYPES)[number];

export const CONTACT_REQUEST_STATUSES = ['pending', 'accepted', 'declined', 'cancelled'] as const;
export type ContactRequestStatus = (typeof CONTACT_REQUEST_STATUSES)[number];

export interface ContactUserProfile {
  avatar: string | null;
  bio?: string | null;
  fullName: string | null;
  id: string;
  username: string | null;
}

/** Owner-side extras of an address book entry; open for later management features. */
export type ContactMetadata = Record<string, unknown>;

/**
 * A contact shared into a Channel as a card (`metadata.card` of the message). Only the reference
 * is authoritative; the name and avatar are the server's snapshot at send time, so a card reads
 * the same in previews and to Agents after the person or Agent changes. Clients look the person
 * or the share up again before acting on it.
 */
export type ContactCard =
  | {
      avatar: string | null;
      name: string | null;
      type: 'user';
      userId: string;
      username: string | null;
    }
  | {
      agentId: string;
      avatar: string | null;
      backgroundColor: string | null;
      name: string | null;
      /** Owner's display name, so the card can say whose Agent it is. */
      ownerName: string | null;
      /** The link share the recipient adds it through. */
      shareId: string;
      type: 'agent';
    };

export type ContactCardType = ContactCard['type'];

/**
 * Stored on a contact request sent from a person's card in a Channel: the card message and who
 * shared it. Server-verified at send time, so it never names a referrer who did not share.
 */
export interface ContactRequestSource {
  channelId: string;
  messageId: string;
  referrerId: string | null;
  type: 'card';
}
