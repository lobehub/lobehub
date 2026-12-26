import type { SPABootstrap } from '@/types/spaServerConfig';

/**
 * Per-user data the server rendered into the main SPA shell
 * (`window.__SPA_BOOTSTRAP__`, see `renderSpaHtml`), computed with the same
 * procedures the client would otherwise call once the session check returns.
 *
 * Each field answers exactly one request: the first `getUserState()` /
 * `getGlobalConfig()` of the page resolves from it, so the bootstrap still
 * flows through the replica and SWR paths (scope guards, `onSuccess` side
 * effects) instead of being written into stores by hand. Every later request,
 * such as an explicit refresh, goes to the network.
 */
let pending: Partial<SPABootstrap> | undefined;
let read = false;

const pendingBootstrap = (): Partial<SPABootstrap> | undefined => {
  if (!read) {
    read = true;
    const bootstrap = typeof window === 'undefined' ? undefined : window.__SPA_BOOTSTRAP__;
    pending = bootstrap && { ...bootstrap };
  }

  return pending;
};

export const takeSpaBootstrap = <K extends keyof SPABootstrap>(
  key: K,
): SPABootstrap[K] | undefined => {
  const bootstrap = pendingBootstrap();
  const value = bootstrap?.[key];
  if (bootstrap) delete bootstrap[key];

  return value;
};
