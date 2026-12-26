export type ShellBackgroundTaskStatus =
  'completed' | 'failed' | 'interrupted' | 'running' | 'stopped';

export type ShellBackgroundTaskHost =
  | { deviceId?: string; kind: 'local' }
  | { deviceId: string; kind: 'device'; workspaceId?: string }
  | { kind: 'sandbox' };

export interface ShellBackgroundTask {
  description: string;
  endedAt?: number;
  error?: string;
  exitCode?: number;
  host: ShellBackgroundTaskHost;
  outputFile?: string;
  startedAt: number;
  status: ShellBackgroundTaskStatus;
  taskId: string;
  taskType: 'shell';
  toolName: 'runCommand';
}

export interface ShellCommandObservation {
  error?: string;
  exitCode?: number;
  notFound?: boolean;
  running: boolean;
  signal?: string;
  stopped?: boolean;
}

interface CreateShellBackgroundTaskOptions {
  command: string;
  description?: string;
  host: ShellBackgroundTaskHost;
  now?: number;
}

type CommandStateLike = Record<string, unknown>;

const isRecord = (value: unknown): value is CommandStateLike =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const readExitCode = (state: CommandStateLike): number | undefined => {
  const exitCode = state.exitCode ?? state.exit_code;
  return typeof exitCode === 'number' ? exitCode : undefined;
};

const readStdoutPath = (state: CommandStateLike): string | undefined => {
  const files = state.outputFiles ?? state.output_files;
  if (!isRecord(files) || !isRecord(files.stdout)) return;
  return typeof files.stdout.path === 'string' ? files.stdout.path : undefined;
};

export const createShellBackgroundTask = (
  state: unknown,
  { command, description, host, now = Date.now() }: CreateShellBackgroundTaskOptions,
): ShellBackgroundTask | undefined => {
  if (!isRecord(state)) return;
  const taskId = state.commandId ?? state.shell_id;
  if (typeof taskId !== 'string' || taskId.length === 0) return;
  if (state.error || state.success === false) return;
  if (readExitCode(state) !== undefined) return;
  if (state.isBackground !== true && state.running !== true) return;

  const outputFile = readStdoutPath(state);
  return {
    description: description?.trim() || command,
    host,
    ...(outputFile && { outputFile }),
    startedAt: now,
    status: 'running',
    taskId,
    taskType: 'shell',
    toolName: 'runCommand',
  };
};

export const withShellBackgroundTask = <T>(
  state: T,
  options: CreateShellBackgroundTaskOptions,
): T => {
  const backgroundTask = createShellBackgroundTask(state, options);
  return backgroundTask ? { ...state, backgroundTask } : state;
};

const resolveEndStatus = (observation: ShellCommandObservation): ShellBackgroundTaskStatus => {
  if (observation.notFound) return 'interrupted';
  if (observation.stopped || observation.signal) return 'stopped';
  if (observation.error) return 'failed';
  if (observation.exitCode !== undefined && observation.exitCode !== 0) return 'failed';
  return 'completed';
};

export const settleShellBackgroundTask = (
  task: ShellBackgroundTask,
  observation: ShellCommandObservation,
  now = Date.now(),
): ShellBackgroundTask => {
  if (task.status !== 'running' || observation.running) return task;

  return {
    ...task,
    endedAt: now,
    ...(observation.error && { error: observation.error }),
    ...(observation.exitCode !== undefined && { exitCode: observation.exitCode }),
    status: resolveEndStatus(observation),
  };
};

const SHELL_NOT_FOUND = /shell id .* not found/i;
const SHELL_OWNED_ELSEWHERE = /shell id .* belongs to another running/i;

export const observeCommandOutput = (state: unknown): ShellCommandObservation | undefined => {
  if (!isRecord(state)) return;
  if (typeof state.error === 'string' && SHELL_OWNED_ELSEWHERE.test(state.error)) return;

  const exitCode = readExitCode(state);
  const signal = typeof state.signal === 'string' && state.signal ? state.signal : undefined;
  const error = typeof state.error === 'string' && state.error ? state.error : undefined;
  const running =
    typeof state.running === 'boolean'
      ? state.running
      : exitCode === undefined && !error && !signal;

  if (running) return { running: true };
  return {
    ...(error && { error }),
    ...(exitCode !== undefined && { exitCode }),
    ...(error && SHELL_NOT_FOUND.test(error) && { notFound: true }),
    running: false,
    ...(signal && { signal }),
  };
};
