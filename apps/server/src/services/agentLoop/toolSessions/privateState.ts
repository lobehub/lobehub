import { z } from 'zod';

import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { invalid, revoked } from '../state';

const envelope = z.object({
  deployment: z.string().min(1),
  id: z.string().min(1),
  version: z.number().int().positive(),
  body: z.unknown(),
});

/** Authenticate the row identity as well as the payload. A valid checkpoint
 * copied from a different principal, action or version cannot be resumed. */
export async function seal(deployment: string, id: string, version: number, body: unknown) {
  const raw = JSON.stringify(envelope.parse({ deployment, id, version, body }));
  if (Buffer.byteLength(raw) > 512 * 1024) invalid();
  return (await KeyVaultsGateKeeper.initWithEnvKey()).encrypt(raw);
}
export async function open<T>(
  deployment: string,
  id: string,
  version: number,
  value: string | null,
): Promise<T> {
  if (!value) revoked();
  const { wasAuthentic, plaintext } = await (
    await KeyVaultsGateKeeper.initWithEnvKey()
  ).decrypt(value);
  if (!wasAuthentic || !plaintext) revoked();
  const data = envelope.parse(JSON.parse(plaintext));
  if (data.deployment !== deployment || data.id !== id || data.version !== version) revoked();
  return data.body as T;
}
