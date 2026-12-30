/** Optional restrictions on an identity-derived storage key. Never supplied by a client. */
export interface SandboxStorageAccess {
  /** Null when the drive is unavailable to this scope. */
  quotaBytes: number | null;
  readOnly: boolean;
  readOnlyAt: string;
  startsAt: string;
}

export const getSandboxStorageAccess = (
  _key: string,
  _userId: string,
): SandboxStorageAccess | undefined => undefined;
