import { copyToClipboard, toast } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { Hash } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import type { ChatStoreState } from '@/store/chat/initialState';
import { operationSelectors } from '@/store/chat/selectors';

import { dataSelectors, type RowTail, useConversationStore } from '../../../../store';
import { defineAction } from '../defineAction';

/**
 * Id of the operation that produced a reply's last step.
 *
 * Resolution order: the creation-provenance stamp persisted on the message
 * (`metadata.operationId`, survives reloads) → the live runtime operation chain,
 * preferring the gateway's server operation id over the local client-generated one.
 */
export const resolveOperationId =
  (tail: RowTail, rowId: string) =>
  (s: ChatStoreState): string | undefined => {
    if (tail.operationId) return tail.operationId;

    const localOpId = s.messageOperationMap[tail.messageId] || s.messageOperationMap[rowId];
    if (!localOpId) return;
    // Only accept an AI-runtime ancestor: messageOperationMap is
    // last-write-wins, so per-message utility operations (translate, …)
    // can own the slot — their ids are not what this action traces.
    const rootOp = operationSelectors.findRootRuntimeOperation(localOpId)(s);
    if (!rootOp) return;
    return rootOp.metadata.serverOperationId ?? rootOp.id;
  };

/**
 * Copies the id of the operation that produced this message, for tracing and
 * bug reports. A reply whose operation is unknown (stored before the id was
 * recorded) keeps the entry, disabled, so the menu has the same shape everywhere.
 * User messages are not produced by an operation and have no entry.
 */
export const copyOperationIdAction = defineAction({
  key: 'copyOperationId',
  useBuild: (ctx) => {
    const { t } = useTranslation('chat');
    const tail = useConversationStore(dataSelectors.getRowTail(ctx.id), isEqual);
    const operationId = useChatStore(resolveOperationId(tail, ctx.id));

    return useMemo(() => {
      if (ctx.role === 'user') return null;
      return {
        disabled: !operationId,
        handleClick: async () => {
          if (!operationId) return;
          await copyToClipboard(operationId);
          toast.success(t('copySuccess', { ns: 'common' }));
        },
        icon: Hash,
        key: 'copyOperationId',
        label: t('messageAction.copyOperationId'),
      };
    }, [t, ctx.role, operationId]);
  },
});
