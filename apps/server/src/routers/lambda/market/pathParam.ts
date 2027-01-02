import { z } from 'zod';

/**
 * Identifiers and versions from these routes are interpolated into Market API paths
 * (`/v1/plugins/${identifier}/manifest`, ...). fetch normalizes `..` segments and treats
 * `?` / `#` as the start of the query or fragment, so an unchecked value can retarget the
 * server-side request to any other Market path, e.g. `../user/creds/kv?`.
 *
 * Plugin identifiers may contain `/` (`lobehub/web-search`), so slashes are allowed between
 * non-empty segments; everything that can change how the path is resolved is rejected.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000- \u007F?#%\\]/;

export const MAX_MARKET_PATH_PARAM_LENGTH = 256;

export const isSafeMarketPathParam = (value: string): boolean => {
  if (!value || value.length > MAX_MARKET_PATH_PARAM_LENGTH) return false;
  if (UNSAFE_CHARS.test(value)) return false;

  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
};

export const marketPathParam = z
  .string()
  .trim()
  .refine(isSafeMarketPathParam, { message: 'Invalid market identifier' });
