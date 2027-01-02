import { CloudSandboxExecutionRuntime } from '@lobechat/builtin-tool-cloud-sandbox/executionRuntime';
import type { ServiceResult } from '@lobechat/tool-runtime';
import { ComputerRuntime } from '@lobechat/tool-runtime';
import { describe, expect, it, vi } from 'vitest';

class TestComputerRuntime extends ComputerRuntime {
  constructor(private readonly serviceResult: ServiceResult) {
    super();
  }

  protected async callService(): Promise<ServiceResult> {
    return this.serviceResult;
  }
}

describe('CloudSandbox access refusals', () => {
  it.each(['writeFile', 'runCommand', 'executeCode', 'exportFile'] as const)(
    'preserves refusal details and failure status for %s',
    async (api) => {
      const error = {
        code: 'FORBIDDEN',
        hint: 'Ask the administrator to review request filtering.',
        message: 'Forbidden',
        status: 403,
      };
      const runtime = new CloudSandboxExecutionRuntime({
        callTool: vi.fn().mockResolvedValue({ error, result: null, success: false }),
        exportAndUploadFile: vi
          .fn()
          .mockResolvedValue({ error, filename: 'page.html', success: false }),
      });

      const result =
        api === 'writeFile'
          ? await runtime.writeFile({ content: '<html></html>', path: '/page.html' })
          : api === 'runCommand'
            ? await runtime.runCommand({ command: 'echo ok' })
            : api === 'executeCode'
              ? await runtime.executeCode({ code: 'print(1)' })
              : await runtime.exportFile({ path: '/page.html' });

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject(error);
    },
  );
});

describe.each(['runCommand', 'executeCode', 'getCommandOutput'] as const)(
  'CloudSandbox %s recreation',
  (api) => {
    it.each([true, false])('surfaces recreation with transport success %s', async (success) => {
      const runtime = new CloudSandboxExecutionRuntime({
        callTool: vi.fn().mockResolvedValue({
          error: success ? undefined : { message: 'missing input file' },
          result: { exitCode: success ? 0 : 1, output: 'partial output' },
          sessionExpiredAndRecreated: true,
          success,
        }),
        exportAndUploadFile: vi.fn(),
      });

      const result =
        api === 'runCommand'
          ? await runtime.runCommand({ command: 'cat /tmp/input' })
          : api === 'executeCode'
            ? await runtime.executeCode({ code: 'print("output")' })
            : await runtime.getCommandOutput({ commandId: 'task-1' });

      expect(result.content).toContain('sandbox session expired and was recreated');
      expect(result.content).toContain(success ? 'partial output' : 'missing input file');
      expect(result.state).toMatchObject({ sessionExpiredAndRecreated: true, success });
    });
  },
);

describe('CloudSandbox file calls in a new sandbox', () => {
  const runtimeWith = (result: object) =>
    new CloudSandboxExecutionRuntime({
      callTool: vi.fn().mockResolvedValue({ sessionExpiredAndRecreated: true, ...result }),
      exportAndUploadFile: vi.fn(),
    });

  it('says why the file is missing', async () => {
    const runtime = runtimeWith({
      error: { message: 'File not found: /work/kit/gen.py' },
      result: null,
      success: false,
    });

    const result = await runtime.editFile({ path: '/work/kit/gen.py', replace: 'b', search: 'a' });

    expect(result.success).toBe(false);
    expect(result.content).toContain('sandbox session expired and was recreated');
    expect(result.content).toContain('File not found: /work/kit/gen.py');
  });

  it('treats a 0-replacement edit as a failure with recreation context intact', async () => {
    const runtime = runtimeWith({
      result: { replacements: 0 },
      success: true,
    });

    const result = await runtime.editFile({ path: '/work/kit/gen.py', replace: 'b', search: 'a' });

    expect(result.success).toBe(false);
    expect(result.content).toContain('sandbox session expired and was recreated');
    expect(result.content).toContain('No occurrences of the search text were found');
    expect(result.error).toMatchObject({ kind: 'stop' });
    expect(result.state).toMatchObject({ path: '/work/kit/gen.py', replacements: 0 });
  });

  it('says why a folder is empty', async () => {
    const runtime = runtimeWith({ result: { files: [], totalCount: 0 }, success: true });

    const result = await runtime.listFiles({ directoryPath: '/work' });

    expect(result.content).toContain('sandbox session expired and was recreated');
  });
});

describe('ComputerRuntime command status mapping', () => {
  it('uses command result success when command transport succeeds with non-zero exit code', async () => {
    const runtime = new TestComputerRuntime({
      result: {
        exitCode: 2,
        stderr: 'failed',
        stdout: 'partial',
        success: false,
      },
      success: true,
    });

    const result = await runtime.runCommand({ command: 'exit 2' });

    expect(result).toMatchObject({
      state: {
        exitCode: 2,
        stderr: 'failed',
        stdout: 'partial',
        success: false,
      },
      success: true,
    });
  });

  it('uses command output result success when background task transport succeeds', async () => {
    const runtime = new TestComputerRuntime({
      result: {
        stdout: 'failed',
        success: false,
      },
      success: true,
    });

    const result = await runtime.getCommandOutput({ commandId: 'task-1' });

    expect(result).toMatchObject({
      state: {
        stdout: 'failed',
        success: false,
      },
      success: true,
    });
  });
});
