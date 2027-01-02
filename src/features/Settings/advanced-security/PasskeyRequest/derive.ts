import { fromBase64Url, toBase64Url } from '@lobechat/device-key';
import { PASSKEY_PRF_INPUT } from '@lobechat/device-key/passkey';

import type { PasskeyAssertionOptions } from '@/libs/better-auth/auth-client';

export type DerivedFromPasskey =
  | { credentialId: string; derived: Uint8Array; state: 'derived' }
  /** The person dismissed the prompt, or has none of the passkeys here. Browsers do not say which. */
  | { state: 'ended' }
  /** The passkey is good to sign in with, but cannot derive a secret. */
  | { state: 'unsupported' };

/**
 * Have a passkey derive the secret that recovers the master key (the PRF extension of WebAuthn).
 * Whether a passkey can do it only shows by trying: it depends on where it is kept, not on when it
 * was made.
 */
export const deriveFromPasskey = async (
  { allowCredentials = [], rpId }: PasskeyAssertionOptions,
  credentialIds: string[],
): Promise<DerivedFromPasskey> => {
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        allowCredentials: allowCredentials
          .filter(({ id }) => credentialIds.includes(id))
          .map(({ id, transports }) => ({
            id: fromBase64Url(id).slice(),
            transports,
            type: 'public-key',
          })),
        // Nobody checks the signature: what the passkey derives is the proof.
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        extensions: { prf: { eval: { first: PASSKEY_PRF_INPUT.slice() } } },
        rpId,
        // Some passkeys derive another secret when they do not check the person.
        userVerification: 'required',
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    if (error instanceof DOMException && ['AbortError', 'NotAllowedError'].includes(error.name))
      return { state: 'ended' };
    throw error;
  }
  if (!credential) return { state: 'ended' };

  const first = credential.getClientExtensionResults().prf?.results?.first;
  if (!first) return { state: 'unsupported' };
  const derived = ArrayBuffer.isView(first)
    ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
    : new Uint8Array(first);
  return {
    credentialId: toBase64Url(new Uint8Array(credential.rawId)),
    derived,
    state: 'derived',
  };
};
