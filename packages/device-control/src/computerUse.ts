/**
 * The device side of the Computer Use `runCommand` tool: which AUV
 * command lines a device accepts, how one runs, and what the tool returns.
 * Shared by the desktop app and `lh connect` so both devices expose the same
 * contract.
 */

export { attachCapturedImages, type CapturedImageRead } from './computerUseCapture';
export {
  type AuvForegroundUse,
  type AuvTarget,
  COMPUTER_IN_USE_EXIT_CODE,
  createComputerInUseResult,
  getAuvForegroundUse,
  getAuvTarget,
} from './computerUseForeground';
export {
  CAPTURE_MAX_EDGE,
  CAPTURE_MAX_PIXELS,
  CAPTURE_WEBP_QUALITY,
  type CaptureImageEncoder,
  createSharpCaptureEncoder,
  fitCaptureSize,
  type ImageSize,
  prepareCaptureForUpload,
  readImageSize,
  type SharpLike,
} from './computerUseImage';

/**
 * The name of Computer Use between the server and a device: a device lists it in
 * `supportedTools`, and the server sends calls under it. The tool the model sees
 * is `builtin-computer-use` (`AuvIdentifier` in `@lobechat/builtin-tool-auv`);
 * this name must stay, because installed desktop apps and CLIs match it exactly.
 */
export const COMPUTER_USE_IDENTIFIER = 'lobe-computer-use';

/** Arguments of one `runCommand` call, after the `auv` executable. */
export interface AuvRunCommandParams {
  argv: string[];
}

/**
 * How a pixel of an uploaded capture maps to a screen point:
 * `screen_x = x + image_x * scaleX`, `screen_y = y + image_y * scaleY`.
 */
export interface AuvImageToScreen {
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
}

/** A picture as a tool result carries it to a vision model (`pluginState.images` entry). */
export interface AuvCapturedImage {
  fileId?: string;
  /** Pixel size of the uploaded picture, which can be smaller than the capture. */
  height?: number;
  mediaType?: string;
  toScreen?: AuvImageToScreen;
  url: string;
  width?: number;
}

export interface AuvRunCommandResult {
  argv: string[];
  /** Process exit status, not verification of the requested UI effect. */
  exitCode: number;
  /** Why the picture a capture command took could not be uploaded. */
  imageError?: string;
  /** The uploaded picture a capture command took. */
  images?: AuvCapturedImage[];
  output: unknown;
  stderr?: string;
}

/** Runs the AUV CLI once; rejects with an `execFile` error on a nonzero exit. */
export type AuvCliExec = (argv: string[]) => Promise<{ stderr: string; stdout: string }>;

const MAX_CLI_ARGUMENTS = 128;
const MAX_CLI_ARGUMENT_LENGTH = 16_384;
const AUV_COMMAND_ID = /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/;

/**
 * `auv setup macos-helper` subcommands an agent may run to install the helper
 * app a device ships and to open the System Settings panes the user approves it in.
 */
export const AUV_MACOS_HELPER_SETUP_COMMANDS = [
  'install',
  'open-accessibility-settings',
  'open-background-items-settings',
  'status',
  'uninstall',
] as const;
const MACOS_HELPER_SETUP_COMMANDS = new Set<string>(AUV_MACOS_HELPER_SETUP_COMMANDS);
/** The others only open System Settings and print nothing. */
const MACOS_HELPER_JSON_COMMANDS = new Set(['install', 'status', 'uninstall']);
const HELP_OPTIONS = new Set(['--help', '-h']);

export interface NormalizeAuvArgvOptions {
  /**
   * Also accept `auv setup macos-helper <command>`. Only for a device that ships
   * its own helper app and hands its path to the CLI itself: argv cannot name
   * one, and without one the CLI would manage the official AUV Helper instead.
   */
  macosHelperSetup?: boolean;
}

/** Whether a command line from {@link normalizeAuvArgv} is a helper setup command, not `invoke`. */
export const isAuvSetupArgv = (argv: string[]): boolean => argv[0] === 'setup';

const normalizeMacosHelperSetupArgv = (argv: string[]): string[] => {
  const command = argv[2] ?? '';
  if (argv[1] !== 'macos-helper' || !MACOS_HELPER_SETUP_COMMANDS.has(command)) {
    throw new Error(
      `AUV setup only supports "setup macos-helper <${AUV_MACOS_HELPER_SETUP_COMMANDS.join('|')}>"`,
    );
  }
  const options = argv.slice(3);
  const unsupported = options.find((option) => option !== '--json' && !HELP_OPTIONS.has(option));
  if (unsupported) throw new Error(`Unsupported AUV setup option: ${unsupported}`);

  const isHelp = options.some((option) => HELP_OPTIONS.has(option));
  if (!isHelp && MACOS_HELPER_JSON_COMMANDS.has(command) && !options.includes('--json')) {
    argv.push('--json');
  }
  return argv;
};

/**
 * Validates the model's argv and returns the command line to run: only
 * `auv invoke <command>` or its help, never a caller-chosen `--store-root`, and
 * `--json` added unless help is requested. With
 * {@link NormalizeAuvArgvOptions.macosHelperSetup}, also the fixed
 * `auv setup macos-helper` subcommands, without any other option.
 */
export const normalizeAuvArgv = (
  params: AuvRunCommandParams,
  { macosHelperSetup = false }: NormalizeAuvArgvOptions = {},
): string[] => {
  if (!Array.isArray(params.argv)) throw new Error('AUV argv must be an array');
  if (params.argv.length < 2) {
    throw new Error('AUV argv must include "invoke" and a command or --help');
  }
  if (params.argv.length > MAX_CLI_ARGUMENTS) {
    throw new Error(`AUV argv cannot contain more than ${MAX_CLI_ARGUMENTS} arguments`);
  }

  const argv = params.argv.map((argument) => {
    if (typeof argument !== 'string') throw new Error('Every AUV argument must be a string');
    if (argument.includes('\0')) throw new Error('AUV arguments cannot contain NUL bytes');
    if (argument.length > MAX_CLI_ARGUMENT_LENGTH) {
      throw new Error(`AUV arguments cannot exceed ${MAX_CLI_ARGUMENT_LENGTH} characters`);
    }
    return argument;
  });

  if (macosHelperSetup && isAuvSetupArgv(argv)) return normalizeMacosHelperSetupArgv(argv);
  if (argv[0] !== 'invoke') {
    throw new Error(
      macosHelperSetup
        ? 'Only "auv invoke" and "auv setup macos-helper" commands are allowed'
        : 'Only "auv invoke" commands are allowed',
    );
  }
  if (
    argv.some((argument) => argument === '--store-root' || argument.startsWith('--store-root='))
  ) {
    throw new Error('AUV --store-root is managed by LobeHub');
  }

  const command = argv[1]!;
  if (
    command !== '--help' &&
    command !== '-h' &&
    command !== 'help' &&
    !AUV_COMMAND_ID.test(command)
  ) {
    throw new Error(`Invalid AUV invoke command: ${command}`);
  }

  const isHelp = argv.some((argument) => HELP_OPTIONS.has(argument)) || command === 'help';
  if (!isHelp && !argv.includes('--json')) argv.push('--json');
  return argv;
};

const parseCliOutput = (stdout: string): unknown => {
  const output = stdout.trim();
  if (!output) return null;

  try {
    return JSON.parse(output);
  } catch {
    return output;
  }
};

/**
 * Runs a command line from {@link normalizeAuvArgv} and keeps AUV's structured
 * failure: `execFile` rejects a nonzero exit even when stdout holds the failure
 * envelope, so that exit becomes a result. Spawn failures and timeouts still throw.
 */
export const runAuvCommand = async (
  params: AuvRunCommandParams,
  argv: string[],
  exec: AuvCliExec,
): Promise<AuvRunCommandResult> => {
  let stdout: string;
  let stderr: string;
  let exitCode = 0;
  try {
    ({ stderr, stdout } = await exec(argv));
  } catch (error) {
    const failure = error as { code?: unknown; killed?: boolean; stderr?: string; stdout?: string };
    if (typeof failure?.code !== 'number' || failure.killed) throw error;
    exitCode = failure.code;
    stdout = failure.stdout ?? '';
    stderr = failure.stderr ?? '';
  }
  const stderrOutput = stderr.trim();

  return {
    argv: [...params.argv],
    exitCode,
    output: parseCliOutput(stdout),
    ...(stderrOutput && { stderr: stderrOutput }),
  };
};

const describeImageScale = ({ height, toScreen, width }: AuvCapturedImage): string[] => {
  if (!width || !height || !toScreen) return [];
  const { scaleX, scaleY, x, y } = toScreen;
  return [
    `The attached image is ${width}×${height} px; its pixel_dimensions and scale_factor above describe the original capture, not this image. ` +
      `To act on a point you see at image (ix, iy), use the screen point (${x} + ix × ${scaleX}, ${y} + iy × ${scaleY}) with \`--relative-to screen\`.`,
  ];
};

/**
 * What the model reads: the command's JSON, whose coordinates it needs to act,
 * and whether the captured picture comes with it.
 */
export const formatAuvContent = ({
  imageError,
  images,
  ...command
}: AuvRunCommandResult): string => {
  const content = JSON.stringify(command);
  if (images?.length) {
    const scales = images.flatMap(describeImageScale);
    return [
      content,
      'The captured image is attached to this result. Look at it directly; do not open its file_path with readFile.',
      ...scales,
    ].join('\n\n');
  }
  return imageError ? `${content}\n\nThe captured image is not attached: ${imageError}` : content;
};

/** The gateway tool-call result for one `runCommand` run. */
export const toAuvToolOutput = (result: AuvRunCommandResult) => ({
  content: formatAuvContent(result),
  ...(result.exitCode !== 0 && {
    error: result.stderr || `Computer Use exited with code ${result.exitCode}`,
  }),
  state: result,
  success: result.exitCode === 0,
});
