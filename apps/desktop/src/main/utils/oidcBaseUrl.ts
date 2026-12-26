import { resolveOidcBaseUrl } from '@lobechat/utils/oidcBaseUrl';

import { netFetch } from './net-fetch';
import { setDesktopUserAgentHeader } from './user-agent';

/** Where the connected server wants the app to sign in and to renew its login. */
export const getOidcBaseUrl = (remoteUrl: string) =>
  resolveOidcBaseUrl(new URL(remoteUrl).origin, (url, init) => {
    setDesktopUserAgentHeader(init.headers);
    return netFetch(url, init);
  });
