import { describe, expect, it } from 'vitest';

import { getWorkspaceErrorText } from './errorText';

/**
 * Stands in for the i18n `t` and echoes the key it was asked for, so the test
 * asserts which locale key the helper resolved rather than a translated string.
 */
const echoT = ((key: string) => `resolved:${key}`) as unknown as Parameters<
  typeof getWorkspaceErrorText
>[1];

const text = (error: unknown, fallbackKey?: string) =>
  getWorkspaceErrorText(error, echoT, fallbackKey);

describe('getWorkspaceErrorText', () => {
  it('resolves a stable code to a locale key instead of showing the code', () => {
    expect(text(new Error('ALREADY_A_MEMBER'))).toBe('resolved:workspaces.error.alreadyMember');
    expect(text(new Error('USER_NOT_FOUND'))).toBe('resolved:workspaces.error.userNotFound');
    expect(text(new Error('OWNER_CANNOT_BE_REMOVED'))).toBe(
      'resolved:workspaces.error.ownerCannotBeRemoved',
    );
  });

  it('collapses an unmapped failure to the generic sentence', () => {
    expect(text(new Error('INTERNAL_SERVER_ERROR'))).toBe('resolved:workspaces.error.generic');
    // A failure carrying no message has nothing to match on either.
    expect(text({})).toBe('resolved:workspaces.error.generic');
  });

  it('explains why a delete was refused instead of showing the code', () => {
    expect(text(new Error('NOT_WORKSPACE_OWNER'))).toBe(
      'resolved:workspaces.error.notWorkspaceOwner',
    );
    expect(text(new Error('WORKSPACE_HAS_ENVIRONMENTS'))).toBe(
      'resolved:workspaces.error.workspaceHasEnvironments',
    );
    expect(text(new Error('AGENT_TRANSFER_PENDING_OWNER_DELETE'))).toBe(
      'resolved:workspaces.error.agentTransferPendingDelete',
    );
  });

  it('handles a thrown non-Error value', () => {
    expect(text('boom')).toBe('resolved:workspaces.error.generic');
    expect(text(undefined)).toBe('resolved:workspaces.error.generic');
  });

  it('honours a caller-supplied fallback key', () => {
    expect(text(new Error('NOPE'), 'workspaces.error.workspaceNotFound')).toBe(
      'resolved:workspaces.error.workspaceNotFound',
    );
  });
});
