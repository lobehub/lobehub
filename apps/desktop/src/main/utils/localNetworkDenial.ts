// macOS Local Network privacy refuses connections to the LAN from an app the user has not
// allowed: Chromium reports ERR_ADDRESS_UNREACHABLE, Node EHOSTUNREACH (errno 65). The app cannot
// read the permission itself, so this failure against a LAN address is the only signal it gets.
const REFUSED = /ADDRESS_UNREACHABLE|EHOSTUNREACH|errno=65\b/i;

const isPrivateIPv4 = (host: string) => {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
};

/** A host on the local network: private or link-local addresses and Bonjour (`.local`) names. */
export const isLanHost = (hostname: string) => {
  const host = hostname.toLowerCase().replaceAll(/^\[|\]$/g, '');
  if (host.endsWith('.local')) return true;
  if (host.includes(':')) return /^fe[89ab]/.test(host) || /^f[cd]/.test(host);
  return isPrivateIPv4(host);
};

/** Whether a failed request to `url` was refused by macOS Local Network privacy. */
export const isLocalNetworkDenial = (
  reason: string,
  url: string | undefined,
  platform: NodeJS.Platform = process.platform,
) => {
  if (platform !== 'darwin' || !url || !REFUSED.test(reason)) return false;
  try {
    return isLanHost(new URL(url).hostname);
  } catch {
    return false;
  }
};
