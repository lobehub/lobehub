import { isGoOperation } from '@lobechat/const/operationId';

import { withoutTurnFields } from './turnMessageMetadata';

/** Imported history keeps its metadata, but cannot refer to a turn of the Go engine. */
export function importedMessageMetadata(input?: Record<string, unknown> | null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input || null;
  const metadata = withoutTurnFields(input);
  if (typeof metadata.operationId === 'string' && isGoOperation(metadata.operationId))
    delete metadata.operationId;
  return metadata;
}
