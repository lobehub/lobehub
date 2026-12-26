import type { TopicTranscriptMessage } from '@lobechat/types';

interface ExportInput {
  items: TopicTranscriptMessage[];
  topic: { id: string; title?: string | null };
}

const string = (value: unknown) => (typeof value === 'string' ? value : undefined);
const index = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/**
 * A readable conversation tree, separate from a privileged model replay.
 * Keep the same identifiers as the transcript, including hidden siblings.
 * Never spread raw metadata, provider reasoning, tool arguments, errors or
 * file records into a portable file.
 */
export function toTopicJson({ topic, items }: ExportInput) {
  return {
    topic: { id: topic.id, title: topic.title },
    messages: items.map((row) => {
      if (!row.files)
        throw new Error(
          'This server does not support attachment references. Update it before exporting JSON.',
        );
      return {
        id: row.id,
        role: row.role,
        content: row.content,
        createdAt: row.createdAt,
        parentId: row.parentId,
        threadId: row.threadId,
        messageGroupId: row.messageGroupId,
        activeBranchIndex: index(row.metadata?.activeBranchIndex),
        operationId: string(row.metadata?.operationId),
        toolCallId: row.toolCallId,
        tools: row.tools?.map((tool) => ({
          id: string(tool?.id),
          apiName: string(tool?.apiName),
          identifier: string(tool?.identifier),
          resultMessageId: string(tool?.result_msg_id),
        })),
        files: row.files.map(({ fileType, id, name, size }) => ({ fileType, id, name, size })),
      };
    }),
  };
}
