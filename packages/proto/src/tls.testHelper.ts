import 'reflect-metadata';

import { webcrypto } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto as Crypto);

const ALGORITHM = { hash: 'SHA-256', name: 'ECDSA', namedCurve: 'P-256' };
const HOUR = 3_600_000;

const generateKeys = () =>
  webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;

export interface Leaf {
  cert: string;
  key: string;
}

/** A root that signs certificates for `localhost`. */
export const createTestCa = async () => {
  const keys = await generateKeys();
  const name = `CN=LobeHub test ${webcrypto.randomUUID()}`;
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true),
    ],
    keys,
    name,
    notAfter: new Date(Date.now() + 24 * HOUR),
    notBefore: new Date(Date.now() - HOUR),
    signingAlgorithm: ALGORITHM,
  });

  const issue = async (
    uris: string[],
    notAfter = new Date(Date.now() + 12 * HOUR),
    notBefore = new Date(Date.now() - 2 * HOUR),
  ) => {
    const own = await generateKeys();
    const leaf = await x509.X509CertificateGenerator.create({
      extensions: [
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([
          x509.ExtendedKeyUsage.serverAuth,
          x509.ExtendedKeyUsage.clientAuth,
        ]),
        new x509.SubjectAlternativeNameExtension([
          { type: 'dns', value: 'localhost' },
          ...uris.map((value) => ({ type: 'url' as const, value })),
        ]),
      ],
      issuer: name,
      notAfter,
      notBefore,
      publicKey: own.publicKey,
      signingAlgorithm: ALGORITHM,
      signingKey: keys.privateKey,
      subject: 'CN=test',
    });
    const key = await webcrypto.subtle.exportKey('pkcs8', own.privateKey);
    return { cert: leaf.toString('pem'), key: x509.PemConverter.encode(key, 'PRIVATE KEY') };
  };

  return {
    issue,
    pem: root.toString('pem'),
    /** A certificate of a service of production. */
    production: (service: string) =>
      issue([`spiffe://production.lobehub.internal/${service}`]) as Promise<Leaf>,
  };
};

export type TestCa = Awaited<ReturnType<typeof createTestCa>>;

/** Puts a certificate, and the roots to trust, where `INTERNAL_TLS_DIR` points. */
export const writeTls = (dir: string, { cert, key }: Leaf, ...roots: TestCa[]) => {
  writeFileSync(path.join(dir, 'tls.crt'), cert);
  writeFileSync(path.join(dir, 'tls.key'), key);
  writeFileSync(path.join(dir, 'ca.crt'), roots.map(({ pem }) => `${pem}\n`).join(''));
};

export const createTlsDir = (leaf: Leaf, ...roots: TestCa[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'internal-tls-'));
  writeTls(dir, leaf, ...roots);
  return dir;
};
