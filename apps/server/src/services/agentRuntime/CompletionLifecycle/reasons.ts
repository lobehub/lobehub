/** Terminal reasons after which the topic's agent may be woken again. */
export const isTopicRunSettledReason = (reason: string) =>
  reason !== 'interrupted' && reason !== 'waiting_for_human' && reason !== 'waiting_for_async_tool';
