import { generateKeyPairSync, randomBytes } from 'node:crypto';

type Env = Record<string, string | undefined>;

/** Where `sandbox` listens. Only LobeHub in the same container reaches it. */
export const SANDBOX_PORT = 9601;
/** Where `local-system` listens, when the task's machine is to be used as the user's computer. */
export const LOCAL_SYSTEM_PORT = 9603;
export const LOCAL_SYSTEM_URL = `http://127.0.0.1:${LOCAL_SYSTEM_PORT}`;
/** Where `serve` keeps files, unless the caller brings storage. */
export const STORAGE_PORT = 9602;
export const STORAGE_URL = `http://127.0.0.1:${STORAGE_PORT}`;

/**
 * What a LobeHub that lives for one evaluation needs besides `DATABASE_URL` and a model key. The image
 * declares most variables as empty strings, so an empty value counts as unset; whatever the caller
 * set is kept.
 */
export const withEvalDefaults = <T extends Env>(env: T): T => {
  const port = env.PORT || '3210';
  const url = `http://localhost:${port}`;
  const defaults = (values: Env) =>
    Object.entries(values).filter(([name]) => !env[name]?.trim()) as [string, string][];

  const base = Object.fromEntries(
    defaults({
      APP_URL: url,
      AUTH_SECRET: randomBytes(32).toString('base64'),
      INTERNAL_APP_URL: url,
      JWKS_KEY: signingKey(),
      KEY_VAULTS_SECRET: randomBytes(32).toString('base64'),
      // The tools of a task are served on its own private network.
      SSRF_ALLOW_PRIVATE_IP_ADDRESS: '1',
      TELEMETRY_DISABLED: '1',
    }),
  );
  // A run is refused without file storage, even one that stores nothing (see storage.ts).
  const storage = env.S3_ENDPOINT?.trim()
    ? {}
    : {
        S3_ACCESS_KEY_ID: 'eval',
        S3_BUCKET: 'eval',
        S3_ENABLE_PATH_STYLE: '1',
        S3_ENDPOINT: STORAGE_URL,
        S3_PUBLIC_DOMAIN: `${STORAGE_URL}/eval`,
        S3_SECRET_ACCESS_KEY: 'eval',
      };
  // The harness runs the commands (see sandbox.ts), unless the caller brings a sandbox. With local-system
  // there is none, so a run that should have used it fails instead of going to a sandbox.
  const localSystem = env.EVAL_LOCAL_SYSTEM?.trim();
  const sandbox = localSystem
    ? { EVAL_LOCAL_SYSTEM_URL: LOCAL_SYSTEM_URL }
    : env.SANDBOX_PROVIDER?.trim()
      ? {}
      : {
          ONLYBOXES_BASE_URL: `http://127.0.0.1:${SANDBOX_PORT}`,
          ONLYBOXES_JIT_SIGNING_KEY: randomBytes(32).toString('hex'),
          SANDBOX_PROVIDER: 'onlyboxes',
        };

  return { ...env, ...base, ...storage, ...sandbox };
};

const signingKey = () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = privateKey.export({ format: 'jwk' });
  return JSON.stringify({ keys: [{ ...key, alg: 'RS256', kid: 'eval', use: 'sig' }] });
};
