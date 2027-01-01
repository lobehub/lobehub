import { describe, expect, it, vi } from 'vitest';

import {
  type ILocalSystemService,
  LocalSystemExecutionRuntime,
} from '../LocalSystemExecutionRuntime';

const createService = (overrides: Partial<ILocalSystemService> = {}): ILocalSystemService => ({
  editLocalFile: vi.fn(),
  getCommandOutput: vi.fn(),
  globFiles: vi.fn(),
  grepContent: vi.fn(),
  killCommand: vi.fn(),
  listLocalFiles: vi.fn(),
  moveLocalFiles: vi.fn(),
  readLocalFile: vi.fn(),
  readLocalFiles: vi.fn(),
  renameLocalFile: vi.fn(),
  runCommand: vi.fn(),
  searchLocalFiles: vi.fn(),
  writeFile: vi.fn(),
  ...overrides,
});

const shellResult = (overrides: Record<string, unknown> = {}) => ({
  exit_code: 0,
  stderr: '',
  stdout: '',
  success: true,
  ...overrides,
});

/** The snippet as it travels: base64 inside the interpreter's own one-liner. */
const codeIn = (command: string) => {
  const base64 = command.match(/(?:b64decode|from)\('([A-Za-z0-9+/=]+)'/)?.[1];
  return base64 ? Buffer.from(base64, 'base64').toString('utf8') : undefined;
};

/**
 * The shell of a machine with these interpreters. `result` is how a snippet
 * ends; a command without one is the question whether the interpreter starts.
 */
const machine = (
  installed: string[],
  result: Record<string, unknown> = {},
  missing: (interpreter: string) => Record<string, unknown> = (interpreter) => ({
    exit_code: 127,
    stderr: `sh: 1: ${interpreter}: not found`,
  }),
) =>
  vi.fn(async ({ command }: { command: string }) => {
    const [interpreter] = command.split(' ');
    if (!installed.includes(interpreter))
      return shellResult({ success: false, ...missing(interpreter) });
    return shellResult(codeIn(command) === undefined ? {} : result);
  });

/** The interpreters a snippet was handed to, in order. */
const snippetsOf = (runCommand: ReturnType<typeof machine>) =>
  runCommand.mock.calls
    .map(([{ command }]) => command)
    .filter((command) => codeIn(command) !== undefined)
    .map((command) => command.split(' ')[0]);

describe('LocalSystemExecutionRuntime.executeCode', () => {
  it('runs python through the shell and returns what the code printed', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ stdout: '42\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'print(6 * 7)',
      cwd: '/Users/me/project',
      description: 'Multiply two numbers',
    });

    expect(output.success).toBe(true);
    expect(output.content).toBe('42');
    expect(output.state).toMatchObject({
      exitCode: 0,
      interpreter: 'python3',
      language: 'python',
      stdout: '42\n',
      success: true,
    });

    const params = runCommand.mock.calls[0][0];
    // The snippet must reach the interpreter unchanged, and the shell must
    // spawn where the agent's working directory is — not in the app's own cwd.
    expect(codeIn(params.command)).toBe('print(6 * 7)');
    expect(params.command.startsWith('python3 -c "')).toBe(true);
    expect(params.cwd).toBe('/Users/me/project');
  });

  it('falls back to `python` when `python3` is not on the machine', async () => {
    const runCommand = machine(['python'], { stdout: 'ok\n' });
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print("ok")', description: 'Print ok' });

    expect(snippetsOf(runCommand)).toEqual(['python3', 'python']);
    expect(output.success).toBe(true);
    expect(output.state).toMatchObject({ interpreter: 'python' });
  });

  it('notices a missing interpreter where the shell says so in its own way', async () => {
    // PowerShell exits 1 and words it in the language of Windows, and a shell
    // that fell back to another directory puts a notice on stdout.
    const runCommand = machine(['python'], { stdout: 'ok\n' }, (interpreter) => ({
      exit_code: 1,
      stderr: `${interpreter} : 无法将“${interpreter}”项识别为 cmdlet、函数、脚本文件或可运行程序的名称。`,
      stdout: 'Working directory does not exist. Falling back to /tmp/x.\n\n',
    }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print("ok")', description: 'Print ok' });

    expect(snippetsOf(runCommand)).toEqual(['python3', 'python']);
    expect(output.content).toBe('ok');
  });

  it('tells the model to stop retrying when no interpreter is installed', async () => {
    const runCommand = machine([]);
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print(1)', description: 'Print one' });

    expect(snippetsOf(runCommand)).toEqual(['python3', 'python']);
    expect(output.success).toBe(false);
    expect(output.content).toContain('No python interpreter is installed');
    // A failure the model can only answer by installing something, never by
    // calling again: `kind: 'stop'` keeps it out of the retry loop.
    expect(output.error).toMatchObject({ kind: 'stop' });
  });

  it('reports a failing snippet as a failure, with its traceback', async () => {
    const runCommand = machine(['python3', 'python'], {
      exit_code: 1,
      stderr: 'Traceback (most recent call last):\nZeroDivisionError: division by zero',
      success: false,
    });
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print(1 / 0)', description: 'Divide' });

    expect(snippetsOf(runCommand)).toEqual(['python3']);
    expect(output.success).toBe(false);
    expect(output.content).toContain('ZeroDivisionError');
    expect(output.content).toContain('Exited with code 1.');
  });

  // Each of these looks like a missing interpreter. Running the snippet again
  // with `python` would repeat whatever it had already written.
  it.each([
    [
      'its own subprocess missed its target',
      {
        exit_code: 1,
        stderr:
          'File "/usr/lib/python3.14/subprocess.py", line 554, in run\nFileNotFoundError: [Errno 2] No such file or directory: \'primer3\'',
      },
    ],
    [
      'it passed on the exit code of a shell that found nothing',
      { exit_code: 127, stderr: 'sh: 1: primer3: not found' },
    ],
  ])('does not run a snippet twice when %s', async (_, result) => {
    const runCommand = machine(['python3', 'python'], { success: false, ...result });
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'call_primer3()', description: 'Design' });

    expect(snippetsOf(runCommand)).toEqual(['python3']);
    expect(output.content).toContain('primer3');
    expect(output.content).not.toContain('is installed');
  });

  it('says so when the code printed nothing', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult());
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'x = 1', description: 'Assign' });

    expect(output.success).toBe(true);
    expect(output.content).toContain('Only what the code prints comes back');
  });

  it('runs javascript on node', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ stdout: 'hi\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'console.log("hi")',
      description: 'Print hi',
      language: 'javascript',
    });

    expect(runCommand.mock.calls[0][0].command.startsWith('node -e "')).toBe(true);
    expect(codeIn(runCommand.mock.calls[0][0].command)).toBe('console.log("hi")');
    expect(output.success).toBe(true);
  });

  it('refuses a language it cannot run, naming the ones it can', async () => {
    const runCommand = vi.fn();
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'const a: number = 1;',
      description: 'Typed code',
      language: 'typescript' as any,
    });

    expect(runCommand).not.toHaveBeenCalled();
    expect(output.success).toBe(false);
    expect(output.content).toContain('javascript, python');
    expect(output.error).toMatchObject({ message: output.content });
  });

  it('refuses a snippet too long to travel in a command line', async () => {
    const runCommand = vi.fn();
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'x'.repeat(16_001),
      description: 'Huge snippet',
    });

    expect(runCommand).not.toHaveBeenCalled();
    expect(output.content).toContain('writeFile');
    expect(output.error).toMatchObject({ message: output.content });
  });

  it('is reachable through executeToolCall, anchored on the working directory', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ stdout: 'done\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeToolCall(
      'executeCode',
      { code: 'print("done")', description: 'Print done' },
      { workingDirectory: '/Users/me/project' },
    );

    expect(output?.content).toBe('done');
    expect(runCommand.mock.calls[0][0].cwd).toBe('/Users/me/project');
  });

  it('takes what the host attached to the call along to the shell', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ sandboxed: true, stdout: 'ok\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));
    const attached = {
      agentId: 'agt',
      env: { LOBEHUB_OPERATION_ID: 'op1' },
      sandbox: true,
      sandboxNetwork: false,
      sandboxRoot: '/Users/me/project',
      topicId: 'tpc',
    };

    const output = await runtime.executeToolCall(
      'executeCode',
      { ...attached, code: 'print("ok")', description: 'Print ok' },
      { workingDirectory: '/Users/me/project' },
    );

    // Without the sandbox the user's setting would read as on while Python
    // writes wherever it likes.
    expect(runCommand.mock.calls[0][0]).toMatchObject(attached);
    // What the device actually did, not what was asked of it.
    expect(output?.state).toMatchObject({ sandboxed: true });
  });

  it.each([
    'Local Sandbox is unavailable on this device: bwrap is not installed.',
    'Local Sandbox requires a working directory.',
  ])('says why the shell refused to start: %s', async (error) => {
    const runCommand = vi.fn().mockResolvedValue({ error, success: false });
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'print(1)',
      description: 'Print one',
      sandbox: true,
    });

    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(output.success).toBe(false);
    expect(output.content).toBe(error);
    expect(output.error).toMatchObject({ message: error });
  });

  it('asks for a file when the system does not take so long a command line', async () => {
    const runCommand = vi.fn().mockResolvedValue({ error: 'spawn ENAMETOOLONG', success: false });
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'x'.repeat(9000), description: 'Long' });

    expect(output.success).toBe(false);
    expect(output.content).toContain('writeFile');
  });

  it('reports a snippet that was killed as a failure', async () => {
    const runCommand = vi.fn().mockResolvedValue({
      running: false,
      signal: 'SIGKILL',
      stderr: '',
      stdout: 'step 1\n',
      success: true,
    });
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'work()', description: 'Work' });

    expect(output.success).toBe(false);
    expect(output.content).toContain('step 1');
    expect(output.content).toContain('killed before it finished');
  });

  it('reports a shell that never started the interpreter as a failure', async () => {
    const runCommand = vi.fn().mockRejectedValue(new Error('Shell service unavailable'));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print(1)', description: 'Print one' });

    // Nothing ran, so there is no exit code — and an absent exit code must not
    // be read as "it ran and printed nothing", which would hide the reason.
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(output.success).toBe(false);
    expect(output.content).toContain('Shell service unavailable');
    expect(output.content).not.toContain('Ran with no output');
    expect(output.state).toMatchObject({ language: 'python', success: false });
  });

  it('hands over the shell session when the snippet outlives its window', async () => {
    const runCommand = vi.fn().mockResolvedValue(
      shellResult({
        shell_id: 'shell-7',
        exit_code: undefined,
        running: true,
        stdout: 'step 1\n',
      }),
    );
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'print("step 1"); sleep(600)',
      description: 'Long job',
    });

    // Told that the code is still going, the model needs the handle that lets
    // it read the rest or stop it.
    expect(output.content).toContain('still running');
    expect(output.content).toContain('shell-7');
    expect(output.content).toContain('getCommandOutput');
    expect(output.state).toMatchObject({ commandId: 'shell-7', running: true });
  });

  it('encodes UTF-8 snippets without relying on Node global Buffer (Electron renderer)', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ stdout: '你好 🚀\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));
    const snippet = 'print("你好 🚀")';

    vi.stubGlobal('Buffer', undefined);
    try {
      const output = await runtime.executeCode({
        code: snippet,
        description: 'Print UTF-8 text',
      });

      expect(output.success).toBe(true);
      expect(output.content).toBe('你好 🚀');
    } finally {
      vi.unstubAllGlobals();
    }

    expect(codeIn(runCommand.mock.calls[0][0].command)).toBe(snippet);
  });
});
