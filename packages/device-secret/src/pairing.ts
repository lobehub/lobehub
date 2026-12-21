import { concatBytes, fromBase64Url, sha256, utf8Encode } from '@lobechat/secret-channel';

const PAIRING_LABEL = 'lobehub/device-secret/pairing-code/v1';

/**
 * The six digits a person compares on both screens when pairing a client with a device. Both sides
 * compute it from the client's public key and the device's identity fingerprint, so a relay that
 * swaps either key shows different digits on the two screens.
 */
export const pairingCode = (clientPublicKey: string, identityKeyFp: string): string => {
  const digest = sha256(
    concatBytes(
      utf8Encode(PAIRING_LABEL),
      fromBase64Url(clientPublicKey),
      utf8Encode(identityKeyFp),
    ),
  );
  const value = ((digest[0] << 16) | (digest[1] << 8) | digest[2]) % 1_000_000;
  return value.toString().padStart(6, '0');
};

/** `123456` → `123 456`, as both screens show it. */
export const formatPairingCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
