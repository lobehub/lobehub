import type { FileUsage } from '@/database/repositories/fileUsage';
import { buildAgentDocumentPath } from '@/features/AgentDocumentPage/navigation';
import { docsPagePath } from '@/features/ResourceHome/paths';
import { libraryFolderPath } from '@/features/ResourceManager/utils/resourcePath';

/** Document sources that belong to an agent's own document tree, which Docs does not open. */
const AGENT_DOCUMENT_SOURCES = new Set(['agent', 'agent-signal']);

/**
 * Where a place that uses a file opens, before the workspace prefix; `undefined`
 * when it has no page of its own to open (a meeting, an agent's document, a
 * channel in a build without channels).
 */
export const fileUsagePath = (
  usage: FileUsage,
  options: { channelsEnabled: boolean },
): string | undefined => {
  switch (usage.kind) {
    case 'topic': {
      // `/topic/:id` resolves the topic's agent and redirects a group topic.
      return `/topic/${encodeURIComponent(usage.id)}`;
    }
    case 'channel': {
      return options.channelsEnabled ? `/channels/${encodeURIComponent(usage.id)}` : undefined;
    }
    case 'knowledgeBase': {
      return libraryFolderPath(usage.id);
    }
    case 'agent': {
      return `/agent/${encodeURIComponent(usage.id)}/knowledge`;
    }
    case 'agentDocument': {
      return buildAgentDocumentPath(usage.id, usage.documentId);
    }
    case 'generation': {
      return `/${usage.mediaType}?topic=${encodeURIComponent(usage.id)}`;
    }
    case 'document': {
      return AGENT_DOCUMENT_SOURCES.has(usage.sourceType) ? undefined : docsPagePath(usage.id);
    }
    case 'meeting': {
      return undefined;
    }
  }
};
