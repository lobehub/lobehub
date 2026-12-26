export const turnPrefix = 'op_go_';

/** Whether the Go engine runs this operation. */
export const isTurn = (operationId: string | null | undefined): operationId is string =>
  !!operationId?.startsWith(turnPrefix);
