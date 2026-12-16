import { serializeForHtml } from '@/server/utils/serializeForHtml';

import { SERVER_CONFIG_PLACEHOLDER } from '../app/lib/serverConfig';

export const injectServerConfig = (html: string, serverConfig: unknown) =>
  serverConfig === undefined
    ? html
    : html.replace(
        SERVER_CONFIG_PLACEHOLDER,
        `window.__SERVER_CONFIG__ = ${serializeForHtml(serverConfig)};`,
      );
