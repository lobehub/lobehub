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

/**
 * Programs known to read a password without showing it. Not a list of what is allowed: any other
 * command at a hidden prompt can be asked for too, and the card then says it is not one of these.
 */
const PASSWORD_PROGRAMS = new Set([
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
]);

export interface TerminalStateInfo {
  /** Whether the tty echoes input (termios ECHO). */
  echo: boolean;
  /** Executable name or path of the terminal's foreground process group leader. */
  foregroundCommand: string;
  /**
   * Whether the tty hands input over line by line (termios ICANON). A program asking for a password
   * hides the input and still reads a line; a shell editing its command line, an editor or a pager
   * hides it too but reads key by key and draws what is typed itself.
   */
  lineMode: boolean;
}

const basename = (command: string): string => {
  const first = command.trim().split(/\s+/)[0] ?? '';
  return first.slice(first.lastIndexOf('/') + 1);
};

/** Whether `command` is a program known to read passwords, rather than one the person must judge. */
export const isPasswordProgram = (command: string): boolean =>
  PASSWORD_PROGRAMS.has(basename(command));

/**
 * Whether the terminal waits at a hidden prompt. Which command may have the secret is the person's
 * call: the request names it, and one that is not sudo or ssh takes a paired client to answer.
 */
export const checkTerminalPasswordTarget = (state: TerminalStateInfo | undefined): GuardResult => {
  if (!state) return { ok: false, reason: 'The terminal state could not be read.' };
  const program = basename(state.foregroundCommand) || 'unknown';
  if (state.echo)
    return {
      ok: false,
      reason: `The terminal is running \`${program}\`, which shows what is typed, so it is not a password prompt (yet).`,
    };
  if (!state.lineMode && !isPasswordProgram(program))
    return {
      ok: false,
      reason: `The terminal is running \`${program}\`, which reads key by key like a shell or an editor, so it is not a password prompt.`,
    };
  return { ok: true };
};
