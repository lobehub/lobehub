/**
 * Where typing a secret is allowed. The rule for both: only into an input the
 * operating system itself hides, so the model cannot read the value back with
 * a screenshot or a terminal read after steering focus somewhere visible.
 */

export interface GuardResult {
  ok: boolean;
  /** Model-facing reason when refused; never contains the secret. */
  reason?: string;
}

/** Accessibility facts about the focused element (macOS AX). */
export interface FocusedElementInfo {
  role?: string;
  subrole?: string;
}

export const checkSecureFieldTarget = (focused: FocusedElementInfo | undefined): GuardResult => {
  if (!focused) return { ok: false, reason: 'No focused input could be read.' };
  if (focused.subrole === 'AXSecureTextField' || focused.role === 'AXSecureTextField')
    return { ok: true };
  return {
    ok: false,
    reason: 'The focused input is not a system password field; secrets are only typed into one.',
  };
};

/** Programs that read a password from the terminal with echo turned off. */
export const TERMINAL_PASSWORD_PROGRAMS: readonly string[] = [
  'sudo',
  'su',
  'ssh',
  'scp',
  'sftp',
  'passwd',
  'login',
  'doas',
  'gpg',
  'gpg-agent',
  'pinentry',
  'pinentry-curses',
  'pinentry-tty',
];

export interface TerminalStateInfo {
  /** Whether the tty echoes input (termios ECHO). */
  echo: boolean;
  /** Executable name or path of the terminal's foreground process group leader. */
  foregroundCommand: string;
}

const basename = (command: string): string => {
  const first = command.trim().split(/\s+/)[0] ?? '';
  return first.slice(first.lastIndexOf('/') + 1);
};

export const checkTerminalPasswordTarget = (state: TerminalStateInfo | undefined): GuardResult => {
  if (!state) return { ok: false, reason: 'The terminal state could not be read.' };
  const program = basename(state.foregroundCommand);
  if (!TERMINAL_PASSWORD_PROGRAMS.includes(program))
    return {
      ok: false,
      reason: `The terminal is running \`${program || 'unknown'}\`, not a password prompt such as sudo.`,
    };
  if (state.echo)
    return {
      ok: false,
      reason: 'The terminal is echoing input, so it is not at a password prompt yet.',
    };
  return { ok: true };
};
