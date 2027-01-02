import { p256 } from '@noble/curves/nist.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

import { DeviceKeyError } from './driver';
import {
  DERIVED_LENGTH,
  type PasskeyAnswer,
  passkeyAnswerInfo,
  passkeyConfirmCode,
  passkeyRequestId,
} from './passkey';
import { fromBase64Url, toBase64Url } from './protocol';
import { type RecoverySecret, recoverySecretOfPasskey } from './recovery';
import { hashOfShared, unseal } from './seal';

interface PendingRequest {
  encryptionKey: Uint8Array;
  kem: Uint8Array;
  point: Uint8Array;
}

export interface PasskeyRequest {
  /** For the person to compare with the page. */
  confirmCode: string;
  encryptionKey: string;
  id: string;
}

/**
 * The app's side of asking for a passkey in the browser. The keys to read an answer are only in
 * memory, and only until the next request.
 */
export class PasskeyRequests {
  private pending?: PendingRequest & { id: string };

  create(): PasskeyRequest {
    this.clear();
    const point = p256.utils.randomSecretKey();
    const kem = ml_kem768.keygen();
    const encryptionKey = new Uint8Array(
      Buffer.concat([p256.getPublicKey(point, false), kem.publicKey]),
    );
    const encoded = toBase64Url(encryptionKey);
    const id = passkeyRequestId(encoded);
    this.pending = { encryptionKey, id, kem: kem.secretKey, point };
    return { confirmCode: passkeyConfirmCode(encoded), encryptionKey: encoded, id };
  }

  /** Who answered is not known: whatever `secret` is used for has to fail with a wrong one. */
  async read(id: string, answer: string): Promise<RecoverySecret & Omit<PasskeyAnswer, 'derived'>> {
    const request = this.pending;
    if (!request || request.id !== id)
      throw new DeviceKeyError('FAILED', 'This app is not waiting for that passkey');
    const text = await unseal(
      {
        agree: async (point) => hashOfShared(request.point, point),
        decapsulate: async (ciphertext) => ml_kem768.decapsulate(ciphertext, request.kem),
        encryptionKey: request.encryptionKey,
      },
      passkeyAnswerInfo(id),
      fromBase64Url(answer),
    );
    const secret = recoverySecretOfPasskey(text.subarray(0, DERIVED_LENGTH));
    const { credentialId, name } = JSON.parse(
      new TextDecoder().decode(text.subarray(DERIVED_LENGTH)),
    );
    text.fill(0);
    return { ...secret, credentialId, name };
  }

  clear() {
    this.pending?.kem.fill(0);
    this.pending?.point.fill(0);
    this.pending = undefined;
  }
}
