// Only for data owned by a single account across *all* its workspaces.
// Keep the resource first so existing explicit invalidation still matches.
export const accountKey = (resource: string, userId: string) =>
  [resource, { accountScope: userId }] as const;

export const isCurrentAccountKey = (key: unknown, scope: string): boolean =>
  Array.isArray(key) &&
  key.length === 2 &&
  typeof key[1]?.accountScope === 'string' &&
  key[1].accountScope === scope.slice(0, scope.lastIndexOf(':'));
