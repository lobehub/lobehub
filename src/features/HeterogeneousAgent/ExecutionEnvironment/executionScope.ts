import type { DeviceExecutionTarget } from '@lobechat/types';

export type ExecutionScope = 'self' | 'workspace';

export interface ExecutionScopeParams {
  canManageAgent: boolean;
  isWorkspaceAgent: boolean;
  policy?: string;
  visibility?: 'private' | 'public';
}

export interface ExecutionScopeState {
  canEditDefault: boolean;
  canEditSelf: boolean;
  scoped: boolean;
}

const isScoped = ({ isWorkspaceAgent, visibility }: ExecutionScopeParams) =>
  isWorkspaceAgent && visibility !== 'private';

export const resolveExecutionScope = (params: ExecutionScopeParams): ExecutionScopeState => {
  if (!isScoped(params)) {
    return { canEditDefault: false, canEditSelf: false, scoped: false };
  }

  const fixed = params.policy === 'fixed';
  return {
    canEditDefault: params.canManageAgent || !fixed,
    canEditSelf: !fixed,
    scoped: true,
  };
};

export interface ScopedTarget {
  deviceId?: string;
  target: DeviceExecutionTarget;
}
