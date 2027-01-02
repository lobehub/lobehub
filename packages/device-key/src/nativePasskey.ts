import { randomBytes } from 'node:crypto';

import { DERIVED_LENGTH, PASSKEY_PRF_INPUT } from './passkey';
import { fromBase64Url, toBase64Url } from './protocol';

/** What the native addon has for passkeys. */
export interface NativePasskey {
  /** Returns the 32 derived bytes, followed by the ID of the passkey. */
  deriveFromPasskey?: (query: {
    clientData: Uint8Array;
    credentialIds: Uint8Array[];
    prfInput: Uint8Array;
    rpId: string;
    window: Uint8Array;
  }) => Promise<Uint8Array>;
}

export type NativePasskeyResult =
  | { credentialId: string; derived: Uint8Array; state: 'derived' }
  /** The person dismissed the prompt, or has none of the passkeys here. Systems do not say which. */
  | { state: 'ended' }
  /** The passkey is good to sign in with, but cannot derive a secret. */
  | { state: 'unsupported' }
  /** This app cannot ask for passkeys of that domain on this computer. */
  | { error?: unknown; state: 'unavailable' };

/**
 * Windows lets an app ask for the passkeys of any domain. So a server only gets its own ones asked
 * for, as in a browser: its host, or a domain that it is part of.
 */
export const isPasskeyDomainOf = (serverUrl: string, rpId: string): boolean => {
  if (!/^[\d.a-z-]+$/.test(rpId) || !URL.canParse(serverUrl)) return false;
  const { hostname, protocol } = new URL(serverUrl);
  if (hostname === rpId) return protocol === 'https:' || rpId === 'localhost';
  return protocol === 'https:' && rpId.includes('.') && hostname.endsWith(`.${rpId}`);
};

/** Ask the system for a passkey, and have it derive what the page in the browser would get from it. */
export const deriveFromNativePasskey = async (
  native: NativePasskey | null,
  { credentialIds, rpId, window }: { credentialIds: string[]; rpId: string; window: Uint8Array },
): Promise<NativePasskeyResult> => {
  // With an empty list the system would offer the passkeys of other accounts.
  if (!native?.deriveFromPasskey || credentialIds.length === 0) return { state: 'unavailable' };
  try {
    const data = await native.deriveFromPasskey({
      // Nobody checks the signature: what the passkey derives is the proof.
      clientData: Buffer.from(
        JSON.stringify({
          type: 'webauthn.get',
          challenge: toBase64Url(randomBytes(32)),
          origin: `https://${rpId}`,
          crossOrigin: false,
        }),
      ),
      credentialIds: credentialIds.map(fromBase64Url),
      prfInput: PASSKEY_PRF_INPUT,
      rpId,
      window,
    });
    const credentialId = toBase64Url(data.subarray(DERIVED_LENGTH));
    if (!credentialIds.includes(credentialId))
      return { error: new Error('Another passkey answered'), state: 'unavailable' };
    return { credentialId, derived: data.subarray(0, DERIVED_LENGTH), state: 'derived' };
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === 'ENDED') return { state: 'ended' };
    if (code === 'NO_PRF') return { state: 'unsupported' };
    return { error, state: 'unavailable' };
  }
};
