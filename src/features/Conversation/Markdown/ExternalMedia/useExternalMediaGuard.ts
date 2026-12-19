import { useMemo } from 'react';

import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { isTrustedMediaUrl } from './isTrustedMediaUrl';
import { rehypeExternalMedia } from './rehypeExternalMedia';

/**
 * The rehype plugin entry that holds back media from addresses outside this deployment until
 * the reader loads them.
 */
export const useExternalMediaGuard = () => {
  const prefixes = useServerConfigStore(serverConfigSelectors.fileUrlPrefixes);

  return useMemo(() => {
    const baseUrl = globalThis.location?.href ?? 'http://localhost/';

    return [
      rehypeExternalMedia,
      { isTrusted: (src: string) => isTrustedMediaUrl(src, { baseUrl, prefixes }) },
    ] as const;
  }, [prefixes]);
};
