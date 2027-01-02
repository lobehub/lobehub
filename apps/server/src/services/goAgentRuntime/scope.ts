import { Code, ConnectError } from '@connectrpc/connect';

export type Scope = { userId: string; workspaceId?: string | null };

export const scopeKey = (scope: Scope) =>
  scope.workspaceId ? 'workspace:' + scope.workspaceId : 'user:' + scope.userId;

export function revoked(): never {
  throw new ConnectError('REVOKED', Code.PermissionDenied);
}
