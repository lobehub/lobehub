import path from 'node:path';

import { revoked } from './state';

const { posix, win32 } = path;
const win = /^(?:[a-z]:[\\/]|\\\\(?![?.]\\))/i;
const illegal = /\p{Cc}/u;

export function canonicalDeviceRoot(value: string) {
  if (!value || value.length > 4096 || illegal.test(value)) revoked();
  const fs = win.test(value) ? win32 : posix;
  if (
    !fs.isAbsolute(value) ||
    value.startsWith('//') ||
    (fs === posix && value.includes('\\')) ||
    (fs === win32 && value.slice(2).includes(':'))
  )
    revoked();
  return fs.resolve(value);
}

export function containsDevicePath(root: string, target: string) {
  const fs = win.test(root) ? win32 : posix;
  if (win.test(target) !== win.test(root)) return false;
  const from = canonicalDeviceRoot(root),
    to = canonicalDeviceRoot(target);
  const rel = fs.relative(from, to);
  return !fs.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + fs.sep);
}

/** Resolve the device's path flavor here. A relative scope must never fall
 * back to the daemon's working directory. Existence and symlink checks are
 * performed by the device, not by the host filesystem. */
export function withinDirectory(root: string, input: unknown) {
  if (typeof input !== 'string' || !input || input.length > 4096 || illegal.test(input)) revoked();
  const fs = win.test(root) ? win32 : posix;
  if (fs === posix && (input.includes('\\') || win.test(input))) revoked();
  if (fs === win32 && (/^[a-z]:(?![\\/])/i.test(input) || /^(?:\\\\[?.]\\|\/\/)/.test(input)))
    revoked();
  const final = canonicalDeviceRoot(fs.resolve(root, input));
  if (!containsDevicePath(root, final)) revoked();
  return final;
}
