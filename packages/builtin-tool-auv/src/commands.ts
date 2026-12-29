const UNKNOWN_COMMAND = /unknown invoke command ([\w.]+)/;
/** One command row of `auv invoke --help`: its name, then platform support. */
const HELP_COMMAND_ROW = /^ {2}([a-z]\w*\.\w+)\s/gim;
/** AUV's own debugging commands, of no use for operating a computer. */
const INTERNAL_GROUPS = ['overlay.', 'scan.'];

/** Asks for the command table; also what the hint is built from. */
export const AUV_HELP_ARGV = ['invoke', '--help'];

/**
 * The command line as shown to people, never executed. Whitespace and empty
 * arguments stay visible.
 */
export const formatAuvCommand = (argv: string[] = []): string =>
  argv.length > 0
    ? `auv ${argv.map((argument) => (/^[\w./:=+-]+$/.test(argument) ? argument : JSON.stringify(argument))).join(' ')}`
    : '';

interface AuvToolOutput {
  content: string;
  error?: unknown;
  success: boolean;
}

const readGuessedCommand = ({ content, error }: AuvToolOutput): string | undefined => {
  const message = typeof error === 'string' ? error : (error as { message?: unknown })?.message;
  return UNKNOWN_COMMAND.exec(
    [content, message].filter((text) => typeof text === 'string').join('\n'),
  )?.[1];
};

/** The help text inside a `runCommand` result, whose content is the serialized run. */
const readHelpOutput = (content: string): string => {
  try {
    const { output } = JSON.parse(content) as { output?: unknown };
    return typeof output === 'string' ? output : '';
  } catch {
    return content;
  }
};

/**
 * Adds the commands that do exist to AUV's "unknown invoke command" failure,
 * whose own text only points at `--help`: models answered it with the next
 * guess (`input.type`, `input.write`, …) instead.
 *
 * The names are read from the device's own AUV. They cannot be listed here or
 * in the tool description: releases rename them (`app.activate` in 0.0.35 is
 * `application.activate` in 0.0.43), and devices run different releases. The
 * guessed command's group comes first, since the group is usually right.
 */
export const withAuvCommandHint = async <T extends AuvToolOutput>(
  result: T,
  runHelp: () => Promise<AuvToolOutput>,
): Promise<T> => {
  if (result.success) return result;
  const guessed = readGuessedCommand(result);
  if (!guessed) return result;

  const help = await runHelp().catch(() => undefined);
  if (!help?.success) return result;

  const commands = [...readHelpOutput(help.content).matchAll(HELP_COMMAND_ROW)]
    .map(([, name]) => name)
    .filter((name) => !INTERNAL_GROUPS.some((group) => name.startsWith(group)));
  if (commands.length === 0) return result;

  const group = `${guessed.split('.')[0]}.`;
  const sorted = [
    ...commands.filter((name) => name.startsWith(group)),
    ...commands.filter((name) => !name.startsWith(group)),
  ];
  const hint = `${guessed} does not exist, so nothing was done. The commands on this device are: ${sorted.join(', ')}. Pick one of them and check its options with ["invoke", "<command>", "--help"].`;

  return { ...result, content: result.content ? `${result.content}\n\n${hint}` : hint };
};
