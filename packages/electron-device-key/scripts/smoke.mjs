/**
 * Exercise the real key store of this machine with a throwaway key:
 *   pnpm build:native && pnpm smoke
 * Linux needs a session bus with a keyring; macOS stores need an app signed for the shared group,
 * so there this only checks that an unsigned process is told so. The post-quantum keys of macOS are also
 * made and used without the keychain, if the Mac has them.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createECDH, createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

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

  const other = createECDH('prime256v1');
  other.generateKeys();
  const own = await native.createAgreementKey(backend, keyId);
  const expected = createHash('sha256').update(other.computeSecret(own)).digest();
  const shared = await native.agree(backend, keyId, other.getPublicKey());
  assert(expected.equals(shared), 'The shared secret differs');
  const offCurve = Buffer.concat([Buffer.of(4), Buffer.alloc(64, 1)]);
  assert.equal(await code(native.agree(backend, keyId, offCurve)), 'FAILED');
  await native.deleteKey(backend, keyId);
  assert.equal(await code(native.agree(backend, keyId, other.getPublicKey())), 'NOT_FOUND');
  console.info(`${backend}: ok`);
};

const mac = async (backend, create = native.createKey) => {
  assert.equal(await code(create(backend, randomUUID())), 'NOT_ENTITLED');
  console.info(`${backend}: refuses an unsigned process`);
};

/** ML-KEM of Node checks what the Secure Enclave makes, like ML-DSA below. */
const mlKem = async (run) => {
  const [line] = run();
  const [name, publicKey, block] = line.split(' ');
  if (name === 'enclave-failed') return console.info(`ML-KEM: ${line}`);
  const key = await webcrypto.subtle.importKey(
    'raw-public',
    Buffer.from(publicKey, 'base64'),
    'ML-KEM-768',
    false,
    ['encapsulateBits'],
  );
  const { ciphertext, sharedKey } = await webcrypto.subtle.encapsulateBits('ML-KEM-768', key);
  assert.deepEqual(run(block, Buffer.from(ciphertext).toString('base64')), [
    `enclave ${Buffer.from(sharedKey).toString('base64')}`,
  ]);
  console.info('ML-KEM enclave: ok');
};

const postQuantum = async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'device-key-'));
  try {
    const sources = ['../native/PostQuantum.swift', 'smoke-post-quantum.swift'].map((file) =>
      path.join(import.meta.dirname, file),
    );
    const program = path.join(directory, 'smoke');
    const swiftc = ['--sdk', 'macosx', 'swiftc', '-parse-as-library', '-swift-version', '5'];
    execFileSync('xcrun', [...swiftc, '-o', program, ...sources], { stdio: 'inherit' });
    const run = (...args) => execFileSync(program, args, { encoding: 'utf8' }).trim().split('\n');
    await mlDsa(run);
    await mlKem(run);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

const mlDsa = async (run) => {
  const message = randomBytes(32);
  const lines = run(message.toString('base64'));
  for (const line of lines) {
    const [name, ...rest] = line.split(' ');
    assert.notEqual(name, 'old-sdk', 'Xcode 26 or later is needed for ML-DSA');
    if (name === 'old-system' || name === 'enclave-failed') {
      console.info(`ML-DSA: ${line}`);
      continue;
    }
    const [point, signature] = rest.map((part) => Buffer.from(part, 'base64'));
    assert.equal(point.length, 1952);
    assert.equal(signature.length, 3309);
    const key = await webcrypto.subtle.importKey('raw-public', point, 'ML-DSA-65', false, [
      'verify',
    ]);
    assert(await webcrypto.subtle.verify('ML-DSA-65', key, signature, message));
    console.info(`ML-DSA ${name}: ok`);
  }
};

/** No prompt here: without a window Windows is not asked, and macOS refuses an unsigned process. */
const passkey = async () => {
  const query = {
    clientData: Buffer.from('{}'),
    credentialIds: [randomBytes(16)],
    prfInput: randomBytes(32),
    rpId: 'example.com',
    window: Buffer.alloc(0),
  };
  const expected = { darwin: ['NOT_ENTITLED', 'UNSUPPORTED'], linux: ['UNSUPPORTED'] };
  const actual = await code(native.deriveFromPasskey(query));
  // UNSUPPORTED on Windows: this one has no library for it.
  assert((expected[process.platform] ?? ['FAILED', 'UNSUPPORTED']).includes(actual), actual);
  assert.throws(() => native.deriveFromPasskey({ ...query, credentialIds: ['id'] }), TypeError);
  console.info(`passkey: ${actual}, as expected`);
};

await passkey();
if (process.platform === 'linux') await linux();
if (process.platform === 'win32') for (const backend of ['cng', 'tpm']) await windows(backend);
if (process.platform === 'darwin') {
  for (const backend of ['secure-enclave-ml-dsa', 'secure-enclave', 'keychain']) await mac(backend);
  await mac('secure-enclave-ml-kem', native.createAgreementKey);
  await postQuantum();
}
