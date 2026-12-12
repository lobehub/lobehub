// Imported by the server for lookup and by the device before spawn. Keep this module free of
// host, shell and sandbox dependencies; unsupported credential names must fail at either end.
const credentialName =
  /^(?:[A-Z][A-Z0-9]*_)*(?:KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE|USERNAME|ACCESS_KEY_ID|CLIENT_ID|TENANT_ID|DATABASE_URL)$/;
const reservedPrefix =
  /^(?:BASH|CURL|DYLD|GIT|LD|LOBEHUB|NODE|NPM_CONFIG|OPENSSL|PYTHON|SSL|SSH|SYSTEMD)_/;

export const isManagedCredentialEnvName = (key: string): boolean =>
  key === 'LOBEHUB_DATABASE_URL' ||
  (key.length <= 128 && credentialName.test(key) && !reservedPrefix.test(key));

/** Validate the original JSON object before a parser can silently strip a key like __proto__. */
export const isManagedCredentialEnv = (v: unknown): v is Record<string, string> => {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  if (proto !== null && proto !== Object.prototype) return false;
  const fields = Object.entries(v);
  return (
    fields.length > 0 &&
    fields.length <= 32 &&
    fields.every(
      ([name, value]) =>
        isManagedCredentialEnvName(name) &&
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 8192 &&
        !value.includes('\0'),
    )
  );
};
