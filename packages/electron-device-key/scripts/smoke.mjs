/**
 * Exercise the real key store of this machine with a throwaway key:
 *   pnpm build:native && pnpm smoke
 * Linux needs a session bus with a keyring; macOS stores need an app signed for the shared group,
 * so there this only checks that an unsigned process is told so.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';

const { native } = createRequire(import.meta.url)('../index.js');
assert(native, 'The addon is not built');

const code = (promise) =>
  promise.then(
    () => 'OK',
    (error) => error.code,
  );

const linux = async () => {
  const keyId = randomUUID();
  assert.equal(await code(native.readSecret(keyId)), 'NOT_FOUND');
  await native.writeSecret(keyId, 'secret ✓');
  assert.equal(await native.readSecret(keyId), 'secret ✓');
  await native.deleteSecret(keyId);
  assert.equal(await code(native.readSecret(keyId)), 'NOT_FOUND');
  assert.equal(await code(native.createKey('tpm', keyId)), 'UNSUPPORTED');
  console.info('keyring: ok');
};

const windows = async (backend) => {
  const keyId = randomUUID();
  let point;
  try {
    point = await native.createKey(backend, keyId);
  } catch (error) {
    // A machine without a TPM; the software store must always work.
    assert.equal(backend, 'tpm', error.message);
    console.info(`${backend}: not available here: ${error.code} ${error.message}`);
    return;
  }
  assert.equal(point.length, 65);
  const payload = randomBytes(40);
  const digest = createHash('sha256').update(payload).digest();
  const signature = await native.signDigest(backend, keyId, digest);
  const algorithm = { hash: 'SHA-256', name: 'ECDSA', namedCurve: 'P-256' };
  const key = await webcrypto.subtle.importKey('raw', point, algorithm, false, ['verify']);
  assert(await webcrypto.subtle.verify(algorithm, key, signature, payload));
  await native.deleteKey(backend, keyId);
  assert.equal(await code(native.signDigest(backend, keyId, digest)), 'NOT_FOUND');
  console.info(`${backend}: ok`);
};

const mac = async (backend) => {
  assert.equal(await code(native.createKey(backend, randomUUID())), 'NOT_ENTITLED');
  console.info(`${backend}: refuses an unsigned process`);
};

if (process.platform === 'linux') await linux();
if (process.platform === 'win32') for (const backend of ['cng', 'tpm']) await windows(backend);
if (process.platform === 'darwin')
  for (const backend of ['secure-enclave', 'keychain']) await mac(backend);
