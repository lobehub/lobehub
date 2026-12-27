/**
 * The commands `auv invoke` offers for operating a computer, as `auv invoke
 * --help` prints them. Models guessed names (`input.type`, `input.click`)
 * instead of asking for the help first, so the tool description spells them out.
 * Left out: `overlay.*` and `scan.*` (AUV's own debugging) and the two
 * spellings it keeps for compatibility.
 */
export const AUV_COMMANDS = [
  'display.list',
  'display.capture',
  'screen.captureRegion',
  'screen.findText',
  'screen.waitForText',
  'screen.clickText',
  'window.list',
  'window.capture',
  'window.findText',
  'window.waitForText',
  'window.clickText',
  'app.activate',
  'app.probePermissions',
  'input.focusText',
  'input.typeText',
  'input.pasteText',
  'input.key',
  'input.keys',
  'input.holdKeys',
  'input.keyboard',
  'input.pointerPosition',
  'input.moveMouse',
  'input.clickPoint',
  'input.drag',
  'input.scroll',
  'input.scrollPoint',
  'input.scrollUntil',
  'mediaControl.nowPlaying',
  'mediaControl.play',
  'mediaControl.pause',
  'mediaControl.togglePlayPause',
  'mediaControl.next',
  'mediaControl.previous',
] as const;

const UNKNOWN_COMMAND = /unknown invoke command ([\w.]+)/;

/**
 * Adds the commands that do exist to AUV's "unknown invoke command" failure,
 * whose own text only points at `--help`. The guessed command's group comes
 * first, since the group is usually right and the verb is not.
 */
export const withAuvCommandHint = <T extends { content: string; success: boolean }>(
  result: T,
): T => {
  if (result.success) return result;

  const error = (result as { error?: unknown }).error;
  const message =
    typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message;
  const guessed = UNKNOWN_COMMAND.exec(
    [result.content, message].filter((text) => typeof text === 'string').join('\n'),
  )?.[1];
  if (!guessed) return result;

  const group = `${guessed.split('.')[0]}.`;
  const related = AUV_COMMANDS.filter((command) => command.startsWith(group));
  const others = AUV_COMMANDS.filter((command) => !command.startsWith(group));
  const hint = [
    `${guessed} does not exist, so nothing was done.`,
    ...(related.length > 0 ? [`${group}* commands: ${related.join(', ')}.`] : []),
    `${related.length > 0 ? 'Others' : 'Commands'}: ${others.join(', ')}.`,
    `Pick one of these and check its options with ["invoke", "<command>", "--help"].`,
  ].join(' ');

  return { ...result, content: result.content ? `${result.content}\n\n${hint}` : hint };
};
