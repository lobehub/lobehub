import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes } from '@noble/hashes/utils.js';

import { encoder, frame } from './frame';
import { fromBase64Url, toBase64Url } from './protocol';
import { seal } from './seal';

/**
 * A desktop app cannot use the passkeys of a website. So it asks a page of that website in the
 * browser, which answers with what the passkey derived, encrypted for this one request. The server
 * passes both on. What is here runs in the page and in the app.
 */

const REQUEST_LABEL = 'lobehub/passkey-request/v1';
export const DERIVED_LENGTH = 32;
const CONFIRM_DIGITS = 6;

/** The input of the PRF. Another one would give another secret, so it never changes. */
export const PASSKEY_PRF_INPUT = encoder.encode('lobehub/master-key/prf/v1');

export interface PasskeyAnswer {
  credentialId: string;
  /** What the passkey derived: 32 bytes, always the same ones for `PASSKEY_PRF_INPUT`. */
  derived: Uint8Array;
  /** What the account calls the passkey. */
  name: string;
}

const digestOf = (encryptionKey: string, purpose: string) =>
  sha256(
    frame(encoder.encode(REQUEST_LABEL), encoder.encode(purpose), fromBase64Url(encryptionKey)),
  );

/**
 * The ID of a request is the hash of the key to answer to. It is in the address of the page, so the
 * server cannot give the page another key.
 */
export const passkeyRequestId = (encryptionKey: string): string =>
  toBase64Url(digestOf(encryptionKey, 'id'));

/** Shown in the app and on the page. A request that somebody else made has another one. */
export const passkeyConfirmCode = (encryptionKey: string): string => {
  const digest = digestOf(encryptionKey, 'confirm');
  const number = new DataView(digest.buffer, digest.byteOffset).getUint32(0);
  return String(number % 10 ** CONFIRM_DIGITS).padStart(CONFIRM_DIGITS, '0');
};

export const passkeyAnswerInfo = (requestId: string): Uint8Array =>
  frame(encoder.encode(REQUEST_LABEL), encoder.encode(requestId));

export const sealPasskeyAnswer = async (
  encryptionKey: string,
  { credentialId, derived, name }: PasskeyAnswer,
): Promise<string> => {
  if (derived.length !== DERIVED_LENGTH) throw new Error('Not what a passkey derives');
  const text = concatBytes(derived, encoder.encode(JSON.stringify({ credentialId, name })));
  const info = passkeyAnswerInfo(passkeyRequestId(encryptionKey));
  return toBase64Url(await seal(fromBase64Url(encryptionKey), info, text));
};
