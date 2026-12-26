// @vitest-environment node
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it } from 'vitest';

import { createPasskeyPlugin } from './passkey';

const RP_ID = 'example.com';
const LEGACY_RP_ID = 'app.example.com';
const SITE = 'https://example.com';
const APP = 'https://app.example.com';
const CURRENT = { 'x-passkey-rp': 'current' };
const LEGACY = { 'x-passkey-rp': 'legacy' };

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest();
const base64url = (value: Buffer) => value.toString('base64url');

/** The subset of CBOR an attestation object needs. */
type Cbor = Buffer | Map<number | string, Cbor> | number | string;
const cborHead = (type: number, length: number) =>
  length < 24
    ? Buffer.from([(type << 5) | length])
    : length < 256
      ? Buffer.from([(type << 5) | 24, length])
      : Buffer.from([(type << 5) | 25, length >> 8, length & 255]);
const cbor = (value: Cbor): Buffer => {
  if (typeof value === 'number') return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (typeof value === 'string')
    return Buffer.concat([cborHead(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  return Buffer.concat([
    cborHead(5, value.size),
    ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item)]),
  ]);
};

interface Credential {
  id: Buffer;
  privateKey: KeyObject;
  publicKey: Buffer;
  rpId: string;
}

/** A software authenticator: like a real one, it binds each credential to the RP ID it was given. */
const createCredential = (rpId: string): Credential => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    id: randomBytes(16),
    privateKey,
    publicKey: cbor(
      new Map<number, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, 'base64url')],
        [-3, Buffer.from(jwk.y!, 'base64url')],
      ]),
    ),
    rpId,
  };
};

const clientData = (type: string, challenge: string, origin: string) =>
  Buffer.from(JSON.stringify({ challenge, crossOrigin: false, origin, type }));

const attest = (credential: Credential, challenge: string, origin: string) => {
  const authData = Buffer.concat([
    sha256(credential.rpId),
    // User present, user verified, attested credential data included; counter 0.
    Buffer.from([0x45, 0, 0, 0, 0]),
    // AAGUID
    Buffer.alloc(16),
    Buffer.from([0, credential.id.length]),
    credential.id,
    credential.publicKey,
  ]);
  return {
    clientExtensionResults: {},
    id: base64url(credential.id),
    rawId: base64url(credential.id),
    response: {
      attestationObject: base64url(
        cbor(
          new Map<string, Cbor>([
            ['fmt', 'none'],
            ['attStmt', new Map()],
            ['authData', authData],
          ]),
        ),
      ),
      clientDataJSON: base64url(clientData('webauthn.create', challenge, origin)),
      transports: ['internal'],
    },
    type: 'public-key',
  };
};

const assert = (credential: Credential, challenge: string, origin: string) => {
  const authenticatorData = Buffer.concat([sha256(credential.rpId), Buffer.from([5, 0, 0, 0, 0])]);
  const data = clientData('webauthn.get', challenge, origin);
  return {
    clientExtensionResults: {},
    id: base64url(credential.id),
    rawId: base64url(credential.id),
    response: {
      authenticatorData: base64url(authenticatorData),
      clientDataJSON: base64url(data),
      signature: base64url(
        sign('sha256', Buffer.concat([authenticatorData, sha256(data)]), credential.privateKey),
      ),
    },
    type: 'public-key',
  };
};

const setup = async ({ legacyRpID }: { legacyRpID?: string } = {}) => {
  const db: Record<string, any[]> = {
    account: [],
    passkey: [],
    session: [],
    user: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: APP,
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    logger: { disabled: true },
    plugins: [
      createPasskeyPlugin({ legacyRpID, origin: [SITE, APP], rpID: RP_ID, rpName: 'Example' }),
    ],
    rateLimit: { enabled: false },
    secret: 'test-secret-test-secret-test-secret',
    trustedOrigins: [SITE, APP],
  });

  /** One browser or app: keeps its own cookies, and sends the same origin and headers throughout. */
  const createClient = (origin: string, headers: Record<string, string> = {}) => {
    const cookies = new Map<string, string>();
    const request = async (path: string, body?: unknown) => {
      const response = await auth.handler(
        new Request(`${APP}/api/auth${path}`, {
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: {
            cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
            origin,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
          },
          method: body === undefined ? 'GET' : 'POST',
        }),
      );
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const separator = pair.indexOf('=');
        cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
      }
      return { data: JSON.parse(await response.text()), status: response.status };
    };

    return {
      list: async () => (await request('/passkey/list-user-passkeys')).data as any[],
      register: async (name: string) => {
        const options = await request('/passkey/generate-register-options');
        const credential = createCredential(options.data.rp.id);
        const { status } = await request('/passkey/verify-registration', {
          name,
          response: attest(credential, options.data.challenge, origin),
        });
        return { credential, status };
      },
      request,
      signIn: async (credential: Credential) => {
        const options = await request('/passkey/generate-authenticate-options');
        const { data, status } = await request('/passkey/verify-authentication', {
          response: assert(credential, options.data.challenge, origin),
        });
        const session = await request('/get-session');
        return {
          code: data?.code,
          rpId: options.data.rpId,
          signedIn: Boolean(session.data?.user),
          status,
        };
      },
      signUp: () =>
        request('/sign-up/email', {
          email: 'user@example.com',
          name: 'user',
          password: 'password-123456',
        }),
    };
  };

  return { createClient, db };
};

describe('createPasskeyPlugin', () => {
  describe('with one RP ID', () => {
    it('binds passkeys to it whether or not the client names an RP', async () => {
      const { createClient, db } = await setup();
      const client = createClient(SITE);
      await client.signUp();

      const { credential, status } = await client.register('Laptop');

      expect(status).toBe(200);
      expect(credential.rpId).toBe('example.com');
      expect(db.passkey[0]).toMatchObject({ name: 'Laptop', rpId: 'example.com' });
      expect(await createClient(SITE).signIn(credential)).toMatchObject({
        rpId: 'example.com',
        signedIn: true,
      });
      expect(await createClient(SITE, LEGACY).signIn(credential)).toMatchObject({
        rpId: 'example.com',
        signedIn: true,
      });
    });

    it('records the last sign-in, and leaves it empty until then', async () => {
      const { createClient } = await setup();
      const client = createClient(SITE);
      await client.signUp();
      const { credential } = await client.register('Laptop');
      expect((await client.list())[0].lastUsedAt).toBeFalsy();

      const before = Date.now();
      await createClient(SITE).signIn(credential);

      const [item] = await client.list();
      expect(new Date(item.lastUsedAt).getTime()).toBeGreaterThanOrEqual(before);
    });

    it('marks no passkey as legacy, including those saved before the RP ID was recorded', async () => {
      const { createClient, db } = await setup();
      const client = createClient(SITE);
      await client.signUp();
      await client.register('Laptop');
      db.passkey[0].rpId = null;

      expect((await client.list())[0].legacy).toBeFalsy();
    });
  });

  describe('with a legacy RP ID', () => {
    it('keeps a client that names no RP on the legacy one', async () => {
      const { createClient, db } = await setup({ legacyRpID: LEGACY_RP_ID });
      const app = createClient(APP);
      await app.signUp();

      const { credential, status } = await app.register('Phone');

      expect(status).toBe(200);
      expect(credential.rpId).toBe('app.example.com');
      expect(db.passkey[0].rpId).toBe('app.example.com');
      expect(await createClient(APP).signIn(credential)).toMatchObject({
        rpId: 'app.example.com',
        signedIn: true,
      });
    });

    it('uses the current RP for clients that ask for it, on either site', async () => {
      const { createClient, db } = await setup({ legacyRpID: LEGACY_RP_ID });
      const client = createClient(SITE, CURRENT);
      await client.signUp();

      const { credential } = await client.register('Laptop');

      expect(db.passkey[0].rpId).toBe('example.com');
      for (const origin of [SITE, APP]) {
        expect(await createClient(origin, CURRENT).signIn(credential)).toMatchObject({
          rpId: 'example.com',
          signedIn: true,
        });
      }
    });

    it('accepts a legacy passkey on the new site and records its use', async () => {
      const { createClient, db } = await setup({ legacyRpID: LEGACY_RP_ID });
      const app = createClient(APP);
      await app.signUp();
      const { credential } = await app.register('Phone');

      expect(await createClient(SITE, LEGACY).signIn(credential)).toMatchObject({
        rpId: 'app.example.com',
        signedIn: true,
      });
      expect(db.passkey[0].lastUsedAt).toBeInstanceOf(Date);
    });

    it('verifies an assertion against the RP it was signed for, not the one the request names', async () => {
      const { createClient } = await setup({ legacyRpID: LEGACY_RP_ID });
      const app = createClient(APP);
      await app.signUp();
      const { credential } = await app.register('Phone');

      expect(await createClient(SITE, CURRENT).signIn(credential)).toMatchObject({
        signedIn: true,
        status: 200,
      });
    });

    it('lists which passkeys are legacy', async () => {
      const { createClient, db } = await setup({ legacyRpID: LEGACY_RP_ID });
      const app = createClient(APP);
      await app.signUp();
      await app.register('Unrecorded');
      await app.register('Phone');
      db.passkey[0].rpId = null;
      const site = createClient(SITE, CURRENT);
      await site.request('/sign-in/email', {
        email: 'user@example.com',
        password: 'password-123456',
      });
      await site.register('Laptop');

      expect((await site.list()).map(({ legacy, name }) => [name, legacy])).toEqual([
        ['Unrecorded', true],
        ['Phone', true],
        ['Laptop', false],
      ]);
    });

    it('does not list passkeys to a signed-out visitor', async () => {
      const { createClient } = await setup({ legacyRpID: LEGACY_RP_ID });

      const { status } = await createClient(SITE, CURRENT).request('/passkey/list-user-passkeys');

      expect(status).toBe(401);
    });

    it.each([
      ['current', CURRENT],
      ['legacy', LEGACY],
    ])('rejects a sibling origin for a %s passkey', async (_, headers) => {
      const { createClient } = await setup({ legacyRpID: LEGACY_RP_ID });
      const owner = createClient(SITE, headers);
      await owner.signUp();
      const { credential } = await owner.register('Key');

      const result = await createClient('https://evil.example.com', headers).signIn(credential);

      expect(result.signedIn).toBe(false);
      expect(result.status).toBeGreaterThanOrEqual(400);
    });

    it('rejects an assertion made for another RP', async () => {
      const { createClient } = await setup({ legacyRpID: LEGACY_RP_ID });
      const owner = createClient(SITE, CURRENT);
      await owner.signUp();
      const { credential } = await owner.register('Laptop');

      const result = await createClient(SITE, CURRENT).signIn({ ...credential, rpId: 'evil.com' });

      expect(result).toMatchObject({ code: 'AUTHENTICATION_FAILED', signedIn: false, status: 400 });
    });

    it.each([{}, { response: {} }, { response: { response: { authenticatorData: 1 } } }])(
      'answers a malformed assertion %j with a client error',
      async (body) => {
        const { createClient } = await setup({ legacyRpID: LEGACY_RP_ID });

        const { status } = await createClient(SITE, CURRENT).request(
          '/passkey/verify-authentication',
          body,
        );

        expect(status).toBe(400);
      },
    );
  });
});
