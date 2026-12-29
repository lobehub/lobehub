import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuvApiName } from '../../types';
import { auvExecutor } from './index';

const { readLocalFileMock, runCommandMock } = vi.hoisted(() => ({
  readLocalFileMock: vi.fn(),
  runCommandMock: vi.fn(),
}));

vi.mock('@/services/electron/auv', () => ({
  electronAuvService: {
    runCommand: runCommandMock,
  },
}));

vi.mock('@/services/electron/localFileService', () => ({
  localFileService: { readLocalFile: readLocalFileMock },
}));

describe('auvExecutor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards a typed CLI invocation through Electron IPC', async () => {
    const params = { argv: ['invoke', 'display.list'] };
    const invocation = {
      argv: params.argv,
      exitCode: 0,
      output: { result: { displays: [{ id: '1' }] } },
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

  it('returns the captured image with the capture', async () => {
    const invocation = {
      argv: ['invoke', 'display.capture'],
      exitCode: 0,
      output: { artifacts: [{ content_type: 'image/webp', file_path: '/tmp/capture.webp' }] },
    };
    runCommandMock.mockResolvedValue(invocation);
    readLocalFileMock.mockResolvedValue({
      content: '[Image: capture.webp]',
      fileType: 'image/webp',
      imageFileId: 'file-1',
      imageUrl: 'https://app/f/file-1',
    });

    const result = await auvExecutor.invoke(
      AuvApiName.runCommand,
      { argv: invocation.argv },
      { messageId: 'capture' },
    );

    expect(readLocalFileMock).toHaveBeenCalledWith({ path: '/tmp/capture.webp' });
    expect(result.state).toEqual({
      ...invocation,
      images: [{ fileId: 'file-1', mediaType: 'image/webp', url: 'https://app/f/file-1' }],
    });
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
