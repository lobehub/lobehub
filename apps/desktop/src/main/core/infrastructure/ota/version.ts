/** A version string safe to use as a directory name under an OTA root. */
export const SAFE_VERSION = /^[\w.+-]{1,64}$/;

export const isSafeVersion = (version: string): boolean =>
  SAFE_VERSION.test(version) && version !== '.' && version !== '..';
