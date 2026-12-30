import type { AccessTable } from '@lobechat/proto/server';

/**
 * Who may call the methods of `businessRpcServices`, a line for each. The server does not start
 * when one is missing. Default: none.
 */
export const businessAccessTable: AccessTable = {};
