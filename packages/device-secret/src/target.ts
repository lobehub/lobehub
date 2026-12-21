import { type AscTarget, hashArgv } from '@lobechat/secret-channel';

import type { GuardResult } from './guards';
import { type BoundTarget, SECURE_FIELD_TARGET_KIND } from './usage';

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const SUDO_PROGRAMS = new Set(['sudo', 'doas', 'su']);
const SSH_PROGRAMS = new Set(['ssh', 'scp', 'sftp']);

/** What the device saw a terminal waiting in: the foreground program and its arguments. */
export interface TerminalObservation {
  argv: string[];
  exePath: string;
}

/**
 * The ASC target for a terminal password prompt. sudo and ssh check the value against a password
 * that already exists, so their requests can use the Base suite; any other prompt accepts what it
 * is given and needs a paired client (ASC-L2-36).
 */
export const terminalTarget = ({ argv, exePath }: TerminalObservation): AscTarget => {
  const program = basename(exePath || argv[0] || '');
  const kind = SUDO_PROGRAMS.has(program)
    ? 'sudo'
    : SSH_PROGRAMS.has(program)
      ? 'ssh'
      : 'pty-prompt';
  return {
    argvDisplay: argv.join(' '),
    argvHash: hashArgv(argv),
    exePath,
    kind,
    verification: 'unverified',
  };
};

/** What the device saw a password field in: the frontmost app. */
export interface SecureFieldObservation {
  appName: string;
  exePath: string;
}

/** The ASC target for a password field in an app. It accepts any value, so it needs a paired client. */
export const secureFieldTarget = ({ appName, exePath }: SecureFieldObservation): AscTarget => ({
  argvDisplay: appName,
  argvHash: hashArgv([exePath]),
  exePath,
  kind: SECURE_FIELD_TARGET_KIND,
  verification: 'unverified',
});

/**
 * Right before typing: the place the secret would go must still be the one the signed request
 * named, so steering focus or swapping the terminal's program after the person answered fails.
 */
export const checkBoundTarget = (
  bound: BoundTarget | undefined,
  observed: AscTarget | undefined,
): GuardResult => {
  if (!bound) return { ok: true };
  if (!observed) return { ok: false, reason: 'The target could not be read.' };
  if (observed.kind !== bound.kind || observed.exePath !== bound.exePath)
    return {
      ok: false,
      reason: 'The target is not the one this secret was requested for.',
    };
  if (observed.argvHash !== bound.argvHash)
    return {
      ok: false,
      reason:
        'The target is running a different command than the one this secret was requested for.',
    };
  return { ok: true };
};
