import type { MessageGlossaryRef } from '@lobechat/types';

import { dataSelectors, type State } from '../../../store';

export const selectConversationGlossaryRefs =
  (id: string) =>
  (state: State): Record<string, MessageGlossaryRef> | undefined =>
    dataSelectors.getDbMessageById(id)(state)?.metadata?.glossaryRefs ??
    dataSelectors.getBlockMetadata(id)(state)?.glossaryRefs ??
    dataSelectors.getDisplayMessageById(id)(state)?.metadata?.glossaryRefs;
