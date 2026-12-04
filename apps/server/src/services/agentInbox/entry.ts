/** Where a queued run of a hosted External Agent keeps its prompt on the operation row. */
export const EXTERNAL_INBOX_METADATA_KEY = 'externalInbox';

export interface ExternalInboxEntry {
  /** The run answers a Channel message. */
  channel: boolean;
  prompt: string;
  queuedAt: string;
  /** `taken` once the agent has read it; the run stays open until its reply. */
  state: 'pending' | 'taken';
  takenAt?: string;
}
