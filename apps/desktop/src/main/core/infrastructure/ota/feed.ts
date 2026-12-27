import type { UpdateChannel } from '@lobechat/electron-client-ipc';
import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';
import type * as z from 'zod/v4';

import { BUILD_CHANNEL, UPDATE_SERVER_URL } from '@/modules/updater/configs';
import { verifyManifestSignature } from '~common/signedJson';

export type OtaFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type OtaChannel = 'stable' | 'beta' | 'canary' | 'nightly';

/** The update server root, without the channel segment UPDATE_SERVER_URL carries. */
export const FEED_BASE_URL =
  UPDATE_SERVER_URL?.replace(/\/(stable|nightly|canary|beta)\/?$/, '').replace(/\/$/, '') || '';

/** A beta build follows the beta feeds when the user picks the canary channel. */
export const otaChannelOf = (channel: UpdateChannel): OtaChannel =>
  BUILD_CHANNEL === 'beta' && channel === 'canary' ? 'beta' : channel;

/** A skipped check: not a failure, the outcome is the message. */
export class SkipCheck extends Error {}

/**
 * Fetch a component's latest.json, validate its shape and verify its signature. A missing
 * feed is a skip, not an error, so a component whose feed is not published yet stays quiet.
 */
export const fetchSignedManifest = async <T extends { signature: string }>({
  fetchImpl,
  maxBytes = 16 * 1024 ** 2,
  publicKey,
  schema,
  url,
}: {
  fetchImpl: OtaFetch;
  maxBytes?: number;
  publicKey: string;
  schema: z.ZodType<T>;
  url: string;
}): Promise<T> => {
  const res = await fetchImpl(url, { cache: 'no-store' });
  if (res.status === 404) throw new SkipCheck('feed-not-found');
  if (!res.ok) throw new Error(`Manifest fetch failed: ${res.status}`);
  const parsed = schema.safeParse(
    JSON.parse(await (await readBlobWithLimit(res, maxBytes)).text()),
  );
  if (!parsed.success) throw new Error('Manifest shape invalid');
  if (!verifyManifestSignature(parsed.data, publicKey)) {
    throw new Error('Manifest signature invalid');
  }
  return parsed.data;
};
