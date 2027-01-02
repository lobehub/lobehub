import { generateKeyPairSync, sign } from 'node:crypto';

import { p256 } from '@noble/curves/nist.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { describe, expect, it } from 'vitest';

import shared from './bothLanguages/signatures.json';
import {
  derToCompact,
  encodePublicKey,
  fromBase64Url,
  isQuantumResistant,
  keyAlgorithm,
  REGISTER_CONTEXT,
  securityCode,
  signatureDigest,
  toBase64Url,
  verifySignature,
} from './protocol';

const secret = new Uint8Array(32).fill(7);
const publicKey = encodePublicKey(p256.getPublicKey(secret, false));
const mlDsa = ml_dsa65.keygen(secret);
const mlDsaPublicKey = encodePublicKey(mlDsa.publicKey);
const payload = new TextEncoder().encode('hello');
const signFor = (context: string) =>
  p256.sign(signatureDigest('ES256', context, payload), secret, {
    format: 'compact',
    prehash: false,
  });

describe('securityCode', () => {
  it('should stay the same for a key, whatever the version of this code', () => {
    expect(securityCode(publicKey)).toBe('43469 00797 62461 95692 89593 06976');
    expect(securityCode(mlDsaPublicKey)).toBe('98973 76600 08821 49301 39841 25735');
  });

  it('should differ for another key and refuse what is not a key', () => {
    const other = p256.getPublicKey(new Uint8Array(32).fill(8), false);
    expect(securityCode(encodePublicKey(other))).not.toBe(securityCode(publicKey));
    expect(() => securityCode(toBase64Url(new Uint8Array(65).fill(4)))).toThrow();
    expect(() => encodePublicKey(p256.getPublicKey(secret, true))).toThrow();
    expect(() => encodePublicKey(mlDsa.publicKey.slice(1))).toThrow();
  });

  it('should tell the algorithm from the key', () => {
    expect(keyAlgorithm(publicKey)).toBe('ES256');
    expect(keyAlgorithm(mlDsaPublicKey)).toBe('ML-DSA-65');
    expect(isQuantumResistant(publicKey)).toBe(false);
    expect(isQuantumResistant(mlDsaPublicKey)).toBe(true);
  });
});

describe('verifySignature', () => {
  it.each(
    shared.keys.flatMap(({ algorithm, cases, publicKey }) =>
      cases.map((it) => ({ ...it, algorithm, publicKey })),
    ),
  )('should decide as the server does: $algorithm, $name', ({ publicKey, ...it }) => {
    const payload = fromBase64Url(it.challenge);
    expect(keyAlgorithm(publicKey)).toBe(it.algorithm);
    expect(shared.context).toBe(REGISTER_CONTEXT);
    expect(
      verifySignature({
        context: REGISTER_CONTEXT,
        payload,
        publicKey,
        signature: it.signature,
      }),
    ).toBe(it.valid);
  });

  const signature = toBase64Url(signFor('a'));

  it('should accept the signature only for its key, purpose and payload', () => {
    expect(verifySignature({ context: 'a', payload, publicKey, signature })).toBe(true);
    expect(verifySignature({ context: 'b', payload, publicKey, signature })).toBe(false);
    expect(
      verifySignature({ context: 'a', payload: new Uint8Array(5), publicKey, signature }),
    ).toBe(false);
    expect(verifySignature({ context: 'a', payload, publicKey, signature: '***' })).toBe(false);
    expect(verifySignature({ context: 'a', payload, publicKey: 'AAAA', signature })).toBe(false);
  });

  it('should not let bytes move between purpose and payload', () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    expect(signatureDigest('ES256', 'ab', encode('c'))).not.toEqual(
      signatureDigest('ES256', 'a', encode('bc')),
    );
  });

  it('should accept the high-s form chips may return', () => {
    const { r, s } = p256.Signature.fromBytes(fromBase64Url(signature), 'compact');
    const high = new p256.Signature(r, p256.Point.Fn.ORDER - s).toBytes('compact');
    expect(
      verifySignature({ context: 'a', payload, publicKey, signature: toBase64Url(high) }),
    ).toBe(true);
  });
});

describe('derToCompact', () => {
  it('should convert DER signatures of any length', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    for (let i = 0; i < 50; i++) {
      const der = sign('sha256', Buffer.from([i]), privateKey);
      const compact = derToCompact(der);
      expect(compact).toHaveLength(64);
      expect(p256.Signature.fromBytes(compact, 'compact').toBytes('der')).toEqual(
        new Uint8Array(der),
      );
    }
  });
});
