import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuvApiName } from '../../types';
import { auvExecutor } from './index';

const { runCommandMock } = vi.hoisted(() => ({
  runCommandMock: vi.fn(),
}));

vi.mock('@/services/electron/auv', () => ({
  electronAuvService: {
    runCommand: runCommandMock,
  },
}));

describe('auvExecutor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards a typed CLI invocation through Electron IPC', async () => {
    const params = { argv: ['invoke', 'display.capture'] };
    const invocation = {
      argv: params.argv,
      exitCode: 0,
      output: { artifacts: [{ file_path: '/tmp/capture.png' }] },
    };
    runCommandMock.mockResolvedValue(invocation);

    const result = await auvExecutor.invoke(AuvApiName.runCommand, params, {
      messageId: 'test-message',
    });

    expect(runCommandMock).toHaveBeenCalledWith(params);
    expect(result).toEqual({
      content: JSON.stringify(invocation),
      state: invocation,
      success: true,
    });
  });
  it('returns the picture the desktop app attached to a capture', async () => {
    const command = { argv: ['invoke', 'display.capture'], exitCode: 0, output: {} };
    const images = [{ fileId: 'file-1', mediaType: 'image/webp', url: 'https://app/f/file-1' }];
    runCommandMock.mockResolvedValue({ ...command, images });

    const result = await auvExecutor.invoke(
      AuvApiName.runCommand,
      { argv: command.argv },
      { messageId: 'capture' },
    );

    expect(result.state).toEqual({ ...command, images });
    expect(result.content).toContain('is attached to this result');
    expect(result.content).not.toContain('https://');
  });

  it('preserves a nonzero CLI result as a failed tool call', async () => {
    const invocation = {
      argv: ['invoke', 'input.typeText'],
      exitCode: 1,
      output: { command_id: 'input.typeText', failure: { kind: 'target_resolution' } },
      stderr: 'target not found',
    };
    runCommandMock.mockResolvedValueOnce(invocation);
    const result = await auvExecutor.invoke(
      AuvApiName.runCommand,
      { argv: invocation.argv },
      { messageId: 'failure' },
    );
    expect(result).toMatchObject({
      content: JSON.stringify(invocation),
      state: invocation,
      success: false,
    });
  });
});
