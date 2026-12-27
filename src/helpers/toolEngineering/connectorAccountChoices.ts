import type { LobeToolManifest } from '@lobechat/context-engine';
import { injectConnectorLinkParam, resolveConnectorLinkParam } from '@lobechat/mecha';

import type { ConnectorLinkSummary } from '@/store/tool/slices/connector/types';

/**
 * The manifest of an app with several accounts, each tool asking which one to
 * run on: the server refuses a call that names none. Fewer leave it as it is.
 */
export const withAccountChoices = (
  manifest: LobeToolManifest,
  accounts: readonly Pick<ConnectorLinkSummary, 'id' | 'name'>[] | undefined,
): LobeToolManifest => {
  if (!accounts || accounts.length < 2) return manifest;
  const param = resolveConnectorLinkParam(manifest.api.map((api) => api.parameters));
  return {
    ...manifest,
    api: manifest.api.map((api) => ({
      ...api,
      parameters: injectConnectorLinkParam(
        (api.parameters ?? {}) as Record<string, unknown>,
        accounts,
        param,
      ) as (typeof api)['parameters'],
    })),
  };
};
