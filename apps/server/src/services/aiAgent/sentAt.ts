import type { LobeChatDatabase } from '@lobechat/database';
import { buildSentAt } from '@lobechat/prompts';
import type { SentAtMetadata } from '@lobechat/types';
import debug from 'debug';

import { UserModel } from '@/database/models/user';

const log = debug('lobe-server:ai-agent:sent-at');

/** The IANA timezone a user picked (or the client detected) in their general settings. */
export const timezoneFromSettings = (settings: { general?: unknown } | null | undefined) =>
  (settings?.general as { timezone?: string } | undefined)?.timezone;

/**
 * Stamps when a user message was sent, in the sender's timezone. A settings
 * read that fails still stamps the time, in UTC, so a send never fails over it.
 */
export const resolveSentAt = async (
  readSettings: () => Promise<{ general?: unknown } | null | undefined>,
  now: Date = new Date(),
): Promise<SentAtMetadata> => {
  try {
    return buildSentAt(now, timezoneFromSettings(await readSettings()));
  } catch (error) {
    log('failed to read the sender timezone, stamping UTC: %O', error);
    return buildSentAt(now);
  }
};

/** `resolveSentAt` for a caller that holds only the database and the sender. */
export const resolveUserSentAt = (db: LobeChatDatabase, userId: string, now?: Date) =>
  resolveSentAt(() => new UserModel(db, userId).getUserSettings(), now);

/**
 * When queued follow-ups that join as one message were sent: the latest of
 * them, since the message is complete only once its last part was typed.
 */
export const followUpsSentAt = (entries: { createdAt: number }[]) =>
  new Date(Math.max(...entries.map((entry) => entry.createdAt)));
