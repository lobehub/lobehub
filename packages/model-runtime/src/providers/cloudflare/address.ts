/** Cloudflare's one setting takes the address of a gateway or the id of an account. */
export const isCloudflareAddress = (baseURLOrAccountID: string) =>
  baseURLOrAccountID.startsWith('http');
