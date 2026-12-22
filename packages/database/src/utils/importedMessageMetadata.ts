import { omitServerSpendOrigin } from '@lobechat/types';

import { withoutLoopFields } from './loopMessageMetadata';

/** Imported history is displayable, but it cannot refer to a live operation,
 * consume its revision or impersonate its sender or billing identity. */
export function importedMessageMetadata(input?: Record<string, unknown> | null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const {
    agentSender: _sender,
    operationId: _operation,
    ...history
  } = withoutLoopFields(omitServerSpendOrigin(input) ?? {});
  return Object.keys(history).length ? history : null;
}
