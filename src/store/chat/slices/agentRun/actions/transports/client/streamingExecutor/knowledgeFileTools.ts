import { isOversizedFileContent } from '@lobechat/prompts';
import type { LobeAgentConfig } from '@lobechat/types';

import { isChunkingUnsupported } from '@/utils/isChunkingUnsupported';

type AgentFile = NonNullable<LobeAgentConfig['files']>[number];

// Tools are selected before context construction hydrates unparsed knowledge files.
export const mayNeedKnowledgeFileRead = (file: AgentFile, canHydrate = true): boolean => {
  if (!file.enabled || !file.id) return false;
  if (typeof file.content === 'string') {
    return isOversizedFileContent(file.content.length, file.originalCharCount);
  }

  const fileType =
    'fileType' in file && typeof file.fileType === 'string' ? file.fileType : file.type;
  return canHydrate && !isChunkingUnsupported(fileType ?? '');
};
