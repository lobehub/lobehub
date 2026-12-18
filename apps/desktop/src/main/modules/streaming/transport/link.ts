import type { StreamLink } from '@lobechat/electron-client-ipc/streaming';

interface CandidateEnd {
  address: string;
  type: string;
}

const PRIVATE_ADDRESS = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^fe80:/i,
  /^f[cd][\da-f]{2}:/i,
];

const isPrivate = (address: string) => PRIVATE_ADDRESS.some((range) => range.test(address));

// Overlay VPNs such as Tailscale use 100.64.0.0/10, which is not private: their traffic may cross
// the internet, so only RFC 1918, link-local and ULA addresses on both ends count as the LAN.
export const classifyLink = (
  pair: { local: CandidateEnd; remote: CandidateEnd } | null | undefined,
): StreamLink | undefined => {
  if (!pair) return undefined;
  const { local, remote } = pair;
  if (/relay/i.test(local.type) || /relay/i.test(remote.type)) return 'relay';
  return isPrivate(local.address) && isPrivate(remote.address) ? 'lan' : 'direct';
};
