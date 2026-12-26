import { useEffect, useMemo } from 'react';

import {
  type AppEntrypoint,
  mcpEntryInstanceId,
  mcpEntryTabKey,
} from '@/features/MCPApp/entrypoints';
import { mcpAppActions } from '@/store/mcpApp/action';
import type { McpLinkApp } from '@/store/mcpApp/store';

interface LinkAppsOptions {
  agentId?: string;
  available: boolean;
  entries: AppEntrypoint[];
  scope?: string;
  topicId?: string;
}

/** Say which links this conversation's apps open, for the cards that hold one. */
export const usePublishLinkApps = ({
  agentId,
  available,
  entries,
  scope,
  topicId,
}: LinkAppsOptions) => {
  // Entries are rebuilt on every render; only their content decides a publish
  const signature = JSON.stringify(
    available && scope
      ? entries.flatMap(({ icon, identifier, linkId, linkPrefixes, toolName }): McpLinkApp[] => {
          if (!linkPrefixes?.length) return [];
          const tab = mcpEntryTabKey(identifier, toolName, linkId);
          const id = mcpEntryInstanceId(scope, tab);
          return [
            {
              call: { agentId, id, identifier, linkId, toolName, topicId },
              icon,
              prefixes: linkPrefixes,
              tab,
            },
          ];
        })
      : [],
  );
  const apps = useMemo<McpLinkApp[]>(() => JSON.parse(signature), [signature]);
  useEffect(() => {
    if (!apps.length) return;
    mcpAppActions.setLinkApps(apps);
    return () => mcpAppActions.setLinkApps([]);
  }, [apps]);
};
