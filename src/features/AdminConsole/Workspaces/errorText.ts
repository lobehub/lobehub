import { ADMIN_CONSOLE_ERROR } from '@lobechat/types';
import type { TFunction } from 'i18next';

/**
 * Locale keys are resolved at runtime here, so the caller's typed `t` cannot
 * prove the mapping is exhaustive. Same escape hatch as
 * `src/utils/locale/runtimeErrorMessage.ts`.
 */
type LooseT = (key: string, options?: Record<string, unknown>) => string;

/** Error messages the admin console matches on; never shown to the user raw. */
const MAPPED_CODES: Record<string, string> = {
  [ADMIN_CONSOLE_ERROR.agentTransferPendingOwnerDelete]:
    'workspaces.error.agentTransferPendingDelete',
  [ADMIN_CONSOLE_ERROR.alreadyMember]: 'workspaces.error.alreadyMember',
  [ADMIN_CONSOLE_ERROR.memberNotFound]: 'workspaces.error.memberNotFound',
  [ADMIN_CONSOLE_ERROR.notWorkspaceOwner]: 'workspaces.error.notWorkspaceOwner',
  [ADMIN_CONSOLE_ERROR.ownerCannotBeRemoved]: 'workspaces.error.ownerCannotBeRemoved',
  [ADMIN_CONSOLE_ERROR.ownerImmutable]: 'workspaces.error.ownerImmutable',
  [ADMIN_CONSOLE_ERROR.userNotFound]: 'workspaces.error.userNotFound',
  [ADMIN_CONSOLE_ERROR.workspaceHasEnvironments]: 'workspaces.error.workspaceHasEnvironments',
  [ADMIN_CONSOLE_ERROR.workspaceNotFound]: 'workspaces.error.workspaceNotFound',
};

/**
 * An admin console mutation failure as user-facing text.
 *
 * The procedures throw tRPC errors whose `message` is a stable code
 * (`ALREADY_A_MEMBER`, `USER_NOT_FOUND`, …) meant for matching, not for reading.
 * Showing it as-is is what leaked English constants into a Chinese UI, so
 * everything unknown collapses to a generic sentence instead.
 */
export const getWorkspaceErrorText = (
  error: unknown,
  t: TFunction<'adminConsole'>,
  fallbackKey = 'workspaces.error.generic',
): string => {
  const message = (error as Error | undefined)?.message;
  const key = message ? MAPPED_CODES[message] : undefined;
  return (t as unknown as LooseT)(key ?? fallbackKey);
};
