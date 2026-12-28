import type { ServiceResult } from '@lobechat/tool-runtime';

/** The sandbox service refused to start a run; keeps the code and status its text leaves out. */
export class HeteroSandboxSpawnError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(error?: ServiceResult['error']) {
    super(error?.message || 'Failed to spawn heterogeneous sandbox');
    this.name = 'HeteroSandboxSpawnError';
    this.code = error?.code ?? error?.name;
    this.status = error?.status;
  }
}
