import { type RemoteControlServiceState, remoteControlServiceState } from './remoteControlService';

/** Who remote control was turned on for: the service's publisher signs in this account alone. */
export interface RemoteControlAccount {
  gatewayUrl: string;
  serverUrl: string;
  userId: string;
}

/** Scheme, host and port; a ws(s) gateway counts as its http(s) twin. */
const originOf = (url: string) => {
  try {
    const parsed = new URL(url.replace(/^ws(s?):/i, 'http$1:'));
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
};

/** Whether two sign-ins are the same account on the same server and gateway. */
export const sameAccount = (a?: RemoteControlAccount, b?: RemoteControlAccount) =>
  !!a &&
  !!b &&
  a.userId === b.userId &&
  originOf(a.serverUrl) !== undefined &&
  originOf(a.serverUrl) === originOf(b.serverUrl) &&
  originOf(a.gatewayUrl) !== undefined &&
  originOf(a.gatewayUrl) === originOf(b.gatewayUrl);

/**
 * What remote control means for this account right now:
 * - `on`: viewers can stream this PC;
 * - `off`: they cannot (turned off, never turned on, or turned on for another account);
 * - `otherUser`: another Windows user is at the PC, and the service serves the one who turned it on;
 * - `outdated`: this LobeHub and the service's publisher speak different protocols until the service
 *   swaps in the publisher this LobeHub brought.
 */
export type RemoteControlCondition = 'on' | 'off' | 'otherUser' | 'outdated';

export interface RemoteControlFacts {
  /** The service was turned on for the account signed in now, and this app holds its secret. */
  accountMatches: boolean;
  otherProtocol: boolean;
  otherUser: boolean;
}

let facts: RemoteControlFacts = { accountMatches: false, otherProtocol: false, otherUser: false };

export const remoteControlFacts = () => facts;

export const setRemoteControlFacts = (next: Partial<RemoteControlFacts>) => {
  facts = { ...facts, ...next };
};

export const remoteControlCondition = (
  service: RemoteControlServiceState = remoteControlServiceState(),
  current: RemoteControlFacts = facts,
): RemoteControlCondition => {
  if (service !== 'running' || !current.accountMatches) return 'off';
  if (current.otherUser) return 'otherUser';
  if (current.otherProtocol) return 'outdated';
  return 'on';
};

/**
 * PowerShell printing `same` when the Windows user at the console is the one running it, else
 * `other` (another user, or nobody: the sign-in screen while switching users).
 */
export const CONSOLE_USER_SCRIPT = [
  '$console = (Get-CimInstance Win32_ComputerSystem).UserName',
  '$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
  "if ($console -and $console -ieq $me) { 'same' } else { 'other' }",
].join('; ');

export const parseConsoleUser = (output: string): 'other' | 'same' | undefined => {
  const last = output.trim().split(/\r?\n/).pop()?.trim();
  return last === 'same' || last === 'other' ? last : undefined;
};
