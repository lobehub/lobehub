import { sha256 } from './host/seal';

/** Where the recording of a turn starts. Go writes below it. */
export const archiveRoot = (tenant: string, operationId: string) =>
  `agent-traces/v1/${sha256(tenant)}/${sha256(operationId)}/`;
