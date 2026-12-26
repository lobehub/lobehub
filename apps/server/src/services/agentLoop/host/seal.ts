import { createHash } from 'node:crypto';

import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

const maxBytes = 4 * 1024 * 1024;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** The value cannot be read with this key, or was sealed for something else. */
export class SealError extends Error {}

/**
 * Encrypts what Go carries for this server without reading it. The context is
 * authenticated with the body, so a value sealed for one turn or call is not
 * accepted for another.
 */
export async function seal(context: string[], body: unknown): Promise<Uint8Array> {
  const raw = Buffer.from(JSON.stringify(body));
  if (raw.length > maxBytes) throw new SealError('Too large to hand to the execution service');
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  return vault.encryptObject(raw, JSON.stringify(context));
}

export async function open<T>(context: string[], value: Uint8Array): Promise<T> {
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  let raw: Buffer;
  try {
    raw = await vault.decryptObject(value, JSON.stringify(context));
  } catch {
    throw new SealError('Sealed value does not belong here');
  }
  return JSON.parse(raw.toString()) as T;
}
