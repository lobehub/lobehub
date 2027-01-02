import type { AuvRunCommandParams, AuvRunCommandResult } from './computerUse';

/**
 * How an AUV command line uses the foreground of the computer:
 * - `none`: it reads, or works in the background. The person using the computer notices nothing.
 * - `view`: it reads the screen as it is, whatever is in front. The person notices nothing either.
 * - `target`: it brings the app or window it names to the front.
 * - `current`: it acts on whatever is in front, or moves the real pointer.
 */
export type AuvForegroundUse = 'current' | 'none' | 'target' | 'view';

/**
 * Commands that never take the keyboard focus or the pointer. Everything not
 * listed counts as taking them, so a command a later AUV release adds waits for
 * the person instead of interrupting them.
 */
const PASSIVE_COMMAND =
  /^(?:display\.list|window\.(?:capture|findText|get|list|waitForText)|input\.getPointerPosition|(?:media|overlay|permission|scan)\.\w+)$/;

const SCREEN_VIEW_COMMAND = /^display\.(?:capture|captureRegion|findText|waitForText)$/;

/** Without `--input-policy`, AUV brings the target to the front for these… */
const KEYBOARD_COMMAND = /^input\.(?:holdKeys|pasteText|performKeyboardInputs|pressKeys|typeText)$/;

/** …and delivers these to the target window in the background. */
const WINDOW_POINTER_COMMAND =
  /^(?:input\.(?:clickPoint|dragMouse)|window\.(?:clickText|scroll|scrollUntil))$/;

const readOption = (argv: string[], name: string): string | undefined => {
  const index = argv.findIndex((argument) => argument === name || argument.startsWith(`${name}=`));
  if (index === -1) return undefined;
  return argv[index] === name ? argv[index + 1] : argv[index]!.slice(name.length + 1);
};

/** Classifies a command line that `normalizeAuvArgv` accepted. */
export const getAuvForegroundUse = (argv: string[]): AuvForegroundUse => {
  // Helper setup opens System Settings for the person to approve in: it must not
  // wait for them to stop typing, nor be taken from the front when they act.
  if (argv[0] === 'setup') return 'none';
  const command = argv[1] ?? '';
  if (
    !command.includes('.') ||
    argv.some((argument) => argument === '--help' || argument === '-h' || argument === '--dry-run')
  )
    return 'none';
  if (SCREEN_VIEW_COMMAND.test(command)) return 'view';
  if (PASSIVE_COMMAND.test(command)) return 'none';

  const target = readOption(argv, '--target');
  const hasWindowTarget = !!target && !target.startsWith('display:');
  if (!hasWindowTarget) return 'current';

  const policy = readOption(argv, '--input-policy');
  if (KEYBOARD_COMMAND.test(command)) return policy?.startsWith('background-') ? 'none' : 'target';
  if (WINDOW_POINTER_COMMAND.test(command))
    return policy === 'foreground-preferred' ? 'target' : 'none';
  return 'target';
};

/** What a command acts on, as `--target` names it. */
export type AuvTarget = { applicationId: string } | { windowId: string };

/** The app or window a command names, or `undefined` when it names none. */
export const getAuvTarget = (argv: string[]): AuvTarget | undefined => {
  const target = readOption(argv, '--target');
  if (!target || target.startsWith('display:')) return undefined;
  if (target.startsWith('window:')) return { windowId: target.slice('window:'.length) };
  return { applicationId: target.replace(/^app:/, '') };
};

/** EX_TEMPFAIL: the command is fine, this is not the moment for it. */
export const COMPUTER_IN_USE_EXIT_CODE = 75;

/** The result of a command that was not run because a person kept using the computer. */
export const createComputerInUseResult = (params: AuvRunCommandParams): AuvRunCommandResult => ({
  argv: [...params.argv],
  exitCode: COMPUTER_IN_USE_EXIT_CODE,
  output: { executed: false, status: 'computer_in_use' },
  stderr:
    'Not run: the user is using this computer, and this command would take the keyboard focus or the pointer from them. Nothing was clicked or typed. Do not retry and do not look for another way to do it. Stop here, tell the user in their language that they are using the computer so you have not touched it, and go on when they tell you to.',
});
