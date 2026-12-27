/**
 * Machine-readable discriminator for a LobeHub Skill provider whose connection
 * is missing or expired. Sent as the tRPC error's `cause.data.code` (surfaced
 * to clients as `error.data.errorData.code`) next to `PRECONDITION_FAILED`.
 *
 * Deliberately not `UNAUTHORIZED`: that code drives the LobeHub / Market
 * re-login flows, and a provider connection is neither.
 */
export const SkillConnectionErrorCode = {
  NotConnected: 'NOT_CONNECTED',
  TokenExpired: 'TOKEN_EXPIRED',
} as const;

export type SkillConnectionErrorCode =
  (typeof SkillConnectionErrorCode)[keyof typeof SkillConnectionErrorCode];

/** Why Market refused to add an account of a provider, or to sign in to one again. */
export const SkillAccountErrorCode = {
  /** The workspace uses a member's connection, which one of its own would replace. */
  Borrowed: 'CONNECTION_BORROWED',
  NotFound: 'CONNECTION_NOT_FOUND',
  /** The provider, or this Market release, keeps one account. */
  NotSupported: 'MULTIPLE_CONNECTIONS_NOT_SUPPORTED',
} as const;

export type SkillAccountErrorCode =
  (typeof SkillAccountErrorCode)[keyof typeof SkillAccountErrorCode];

/** Why an account could not be added or signed in to, when Market said so. */
export const getSkillAccountErrorCode = (error: unknown): SkillAccountErrorCode | undefined => {
  const code = (error as { data?: { errorData?: { code?: unknown } } } | null)?.data?.errorData
    ?.code;
  return Object.values(SkillAccountErrorCode).find((item) => item === code);
};

/** Whether a tRPC client error carries a provider-connection discriminator. */
export const isSkillConnectionError = (error: unknown): boolean => {
  const data = (error as { data?: { code?: unknown; errorData?: { code?: unknown } } } | null)
    ?.data;
  return (
    data?.code === 'PRECONDITION_FAILED' &&
    Object.values<unknown>(SkillConnectionErrorCode).includes(data.errorData?.code)
  );
};
