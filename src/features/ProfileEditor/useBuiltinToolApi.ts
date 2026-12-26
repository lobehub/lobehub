import { AgentDocumentsIdentifier, LibraryManifest } from '@lobechat/builtin-tool-agent-documents';
import type { LobeChatPluginApi } from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useToolStore } from '@/store/tool';

/**
 * What a builtin tool can do, as a run gets it: the documents tool also carries the
 * knowledge-base functions once the two are merged, which its static manifest does not say.
 */
export const useBuiltinToolApi = (identifier: string): LobeChatPluginApi[] | undefined => {
  const merged = useServerConfigStore(serverConfigSelectors.enableAgentKnowledgeSpace);
  const api = useToolStore(
    (s) => s.builtinTools.find((tool) => tool.identifier === identifier)?.manifest.api,
    isEqual,
  );

  return merged && api && identifier === AgentDocumentsIdentifier ? LibraryManifest.api : api;
};
