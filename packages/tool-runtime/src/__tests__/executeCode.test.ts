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
  const base64 = command.match(/'([A-Za-z0-9+/=]+)'/)?.[1];
  return base64 ? Buffer.from(base64, 'base64').toString('utf8') : undefined;
};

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
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce(
        shellResult({ exit_code: 127, stderr: 'sh: 1: python3: not found', success: false }),
      )
      .mockResolvedValueOnce(shellResult({ stdout: 'ok\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print("ok")', description: 'Print ok' });

    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand.mock.calls[1][0].command.startsWith('python ')).toBe(true);
    expect(output.success).toBe(true);
    expect((output.state as { interpreter: string }).interpreter).toBe('python');
  });

  it('tells the model to stop retrying when no interpreter is installed', async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValue(
        shellResult({ exit_code: 127, stderr: 'sh: 1: python3: not found', success: false }),
      );
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print(1)', description: 'Print one' });

    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(output.success).toBe(false);
    expect(output.content).toContain('No python interpreter is installed');
    // A failure the model can only answer by installing something, never by
    // calling again: `kind: 'stop'` keeps it out of the retry loop.
    expect(output.error).toMatchObject({ kind: 'stop' });
  });

  it('reports a failing snippet as a failure, with its traceback', async () => {
    const runCommand = vi.fn().mockResolvedValue(
      shellResult({
        exit_code: 1,
        stderr: 'Traceback (most recent call last):\nZeroDivisionError: division by zero',
        success: false,
      }),
    );
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'print(1 / 0)', description: 'Divide' });

    // The interpreter ran, so there is no second attempt and no install advice:
    // the code is what failed.
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(output.success).toBe(false);
    expect(output.content).toContain('ZeroDivisionError');
    expect(output.content).toContain('Exited with code 1.');
  });

  it('does not read a snippet\'s own "No such file or directory" as a missing interpreter', async () => {
    const runCommand = vi.fn().mockResolvedValue(
      shellResult({
        exit_code: 1,
        stderr: "FileNotFoundError: [Errno 2] No such file or directory: 'data.csv'",
        success: false,
      }),
    );
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({ code: 'open("data.csv")', description: 'Open csv' });

    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(output.content).toContain('FileNotFoundError');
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

  it("carries the run's sandbox policy into the shell", async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ sandboxed: true, stdout: 'ok\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'print("ok")',
      cwd: '/Users/me/project',
      description: 'Print ok',
      sandbox: true,
      sandboxNetwork: false,
      sandboxRoot: '/Users/me/project',
    });

    // The snippet is spawned through the same shell as a command, so it has to
    // be fenced by the same policy: without this the user's sandbox reads as on
    // while Python writes wherever it likes.
    expect(runCommand.mock.calls[0][0]).toMatchObject({
      sandbox: true,
      sandboxNetwork: false,
      sandboxRoot: '/Users/me/project',
    });
    // What the device actually did, not what was asked of it.
    expect(output.state).toMatchObject({ sandboxed: true });
  });

  it('sends no sandbox fields when the run is not fenced', async () => {
    const runCommand = vi.fn().mockResolvedValue(shellResult({ stdout: 'ok\n' }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    await runtime.executeCode({ code: 'print("ok")', description: 'Print ok' });

    const params = runCommand.mock.calls[0][0];
    expect(params).not.toHaveProperty('sandbox');
    expect(params).not.toHaveProperty('sandboxNetwork');
    expect(params).not.toHaveProperty('sandboxRoot');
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

  it("does not re-run a snippet whose own subprocess call missed its target", async () => {
    const runCommand = vi.fn().mockResolvedValue(
      shellResult({
        exit_code: 1,
        stderr: [
          'Traceback (most recent call last):',
          '  File "<lobehub-code>", line 3, in <module>',
          '  File "/usr/lib/python3.14/subprocess.py", line 554, in run',
          "FileNotFoundError: [Errno 2] No such file or directory: 'primer3'",
        ].join('\n'),
        success: false,
      }),
    );
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'import subprocess\nopen("out.txt", "w").write("x")\nsubprocess.run(["primer3"])',
      description: 'Call primer3',
    });

    // The traceback names both `python3` (its own stdlib path) and "no such
    // file or directory", yet the interpreter plainly ran: trying `python` next
    // would write the file a second time and then blame a missing interpreter.
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(output.content).toContain('primer3');
    expect(output.content).not.toContain('is installed');
  });

  it('keeps the output of a snippet that chose exit code 127 itself', async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValue(shellResult({ exit_code: 127, stdout: 'checked\n', success: false }));
    const runtime = new LocalSystemExecutionRuntime(createService({ runCommand }));

    const output = await runtime.executeCode({
      code: 'print("checked"); sys.exit(127)',
      description: 'Exit with the shell\'s own not-found code',
    });

    // 127 is how a shell says "no such program", but something printed, so the
    // interpreter was there and the code owns that exit code.
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(output.content).toContain('checked');
    expect(output.content).not.toContain('is installed');
  });
});
