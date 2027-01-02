import type { ChatStore } from '@/store/chat/store';

export const retireSupersededOperations = (
  get: () => ChatStore,
  operationId: string,
  localOperationId: string,
) => {
  // Reconnect may already own a stream OR still be awaiting its token. Both
  // lose ownership here. Retire only local operations; never interrupt or
  // settle the server run that this replacement is about to consume.
  const operations = Object.values(get().operations ?? {});
  const retired = new Set(
    operations
      .filter(
        (op) =>
          op.id !== localOperationId &&
          op.type === 'execServerAgentRuntime' &&
          op.metadata.serverOperationId === operationId,
      )
      .map((op) => op.id),
  );
  const retire = (id: string): void => {
    if (id === localOperationId) return;
    for (const child of operations.filter((op) => op.parentOperationId === id)) retire(child.id);
    if (get().operations[id]?.status === 'running') get().completeOperation(id);
  };
  retired.forEach(retire);
};
