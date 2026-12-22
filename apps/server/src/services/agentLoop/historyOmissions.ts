import { type ChatToolPayload, MessageMetadataSchema } from '@lobechat/types';
import { z } from 'zod';

// Only these fixed counters can enter the protected trace. Unknown extension
// names, field values, raw reasoning and signed provider state stay in PG.
const count = z.number().int().positive().optional();
export const historyOmissionsSchema = z.object({
  privateReasoning: count,
  privateSignatures: count,
  unknownMetadataFields: count,
  unknownToolFields: count,
});

export type HistoryOmissions = z.infer<typeof historyOmissionsSchema>;

const metadataFields = new Set([
  ...Object.keys(MessageMetadataSchema.shape),
  'loopAck',
  'loopAction',
  'loopLink',
  'loopNotifications',
  'loopRoute',
]);

const toolFields = {
  apiName: true,
  arguments: true,
  executor: true,
  id: true,
  identifier: true,
  intervention: true,
  result_msg_id: true,
  source: true,
  thoughtSignature: true,
  type: true,
} satisfies Record<keyof ChatToolPayload, true>;

type Source = {
  id: string;
  metadata: unknown;
  ownRow?: boolean;
  privateReasoning?: boolean;
  privateSignature?: boolean;
  tools: unknown;
};

export function countHistoryOmissions(
  counts: HistoryOmissions,
  rows: Source[],
  selected: Set<string>,
) {
  function inc(key: keyof HistoryOmissions) {
    counts[key] = (counts[key] ?? 0) + 1;
  }
  for (const row of rows) {
    if (!row.ownRow || !selected.has(row.id)) continue;
    if (row.privateReasoning) inc('privateReasoning');
    if (row.privateSignature) inc('privateSignatures');
    const metadata = row.metadata;
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata))
      for (const key of Object.keys(metadata))
        if (!metadataFields.has(key)) inc('unknownMetadataFields');
    if (!Array.isArray(row.tools)) continue;
    for (const tool of row.tools) {
      if (!tool || typeof tool !== 'object' || Array.isArray(tool)) continue;
      if (tool.thoughtSignature) inc('privateSignatures');
      for (const key of Object.keys(tool))
        if (!Object.hasOwn(toolFields, key)) inc('unknownToolFields');
    }
  }
}
