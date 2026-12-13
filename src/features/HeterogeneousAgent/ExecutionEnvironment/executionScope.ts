import type { DeviceExecutionTarget } from '@lobechat/types';

export type ExecutionScope = 'self' | 'workspace';

export type RunSource = 'default' | 'fixed' | 'self';

export interface ExecutionScopeParams {
  canManageAgent: boolean;
  hasOverride: boolean;
  isWorkspaceAgent: boolean;
  policy?: string;
  visibility?: 'private' | 'public';
}

export interface ExecutionScopeState {
  canEditDefault: boolean;
  canEditSelf: boolean;
  initialScope?: ExecutionScope;
  scoped: boolean;
}

const isScoped = ({ isWorkspaceAgent, visibility }: ExecutionScopeParams) =>
  isWorkspaceAgent && visibility !== 'private';

export const resolveExecutionScope = (params: ExecutionScopeParams): ExecutionScopeState => {
  if (!isScoped(params)) {
    return { canEditDefault: false, canEditSelf: false, initialScope: undefined, scoped: false };
  }

  const { canManageAgent, hasOverride, policy } = params;
  if (canManageAgent) {
    return {
      canEditDefault: true,
      canEditSelf: true,
      initialScope: hasOverride ? 'self' : 'workspace',
      scoped: true,
    };
  }

  const fixed = policy === 'fixed';
  return {
    canEditDefault: false,
    canEditSelf: !fixed,
    initialScope: fixed ? 'workspace' : 'self',
    scoped: true,
  };
};

export const resolveRunSource = (params: ExecutionScopeParams): RunSource | undefined => {
  if (!isScoped(params)) return;
  if (!params.canManageAgent && params.policy === 'fixed') return 'fixed';
  return params.hasOverride ? 'self' : 'default';
};

export interface ScopedTarget {
  deviceId?: string;
  target: DeviceExecutionTarget;
}

export interface PanelSelection extends Partial<ScopedTarget> {
  isSelectable: boolean;
}

export const resolvePanelSelection = (
  view: Pick<ExecutionScopeState, 'canEditDefault' | 'canEditSelf'> & {
    hasOverride: boolean;
    scope?: ExecutionScope;
    workspaceDefault: ScopedTarget;
  },
  effective: ScopedTarget & { isPending: boolean; isSelectable: boolean },
): PanelSelection => {
  if (view.scope === 'workspace')
    return { ...view.workspaceDefault, isSelectable: view.canEditDefault && !effective.isPending };
  if (view.scope === 'self')
    return view.hasOverride
      ? {
          deviceId: effective.deviceId,
          isSelectable: view.canEditSelf && !effective.isPending,
          target: effective.target,
        }
      : { isSelectable: view.canEditSelf && !effective.isPending };
  return {
    deviceId: effective.deviceId,
    isSelectable: effective.isSelectable,
    target: effective.target,
  };
};
