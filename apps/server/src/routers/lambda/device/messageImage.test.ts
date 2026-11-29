import { describe, expect, it, vi } from 'vitest';

import { readMessageImage } from './messageImage';

const session = '6dd6da3d-4cce-4776-b75b-3bea0332796d';
const cwd = '/home/ubuntu/project';
const scratchpad = `/tmp/claude-1000/-home-ubuntu-project/${session}/scratchpad`;
const image = `${scratchpad}/chart.png`;
const route = { deviceId: 'device-A', deviceUserId: 'self', heteroType: 'claude-code' };
const message = {
  agentId: 'agent',
  content: `![chart](${image})`,
  metadata: { heteroSessionId: session, operationId: 'op-A' },
  role: 'assistant',
  topicId: 'topic',
};
const operation = {
  agentId: 'agent',
  metadata: { heteroDeviceRoute: route },
  topicId: 'topic',
  userId: 'self',
};
const deps = () => ({
  findMessage: vi.fn().mockResolvedValue(message),
  findOperation: vi.fn().mockResolvedValue(operation),
  getDevice: vi.fn().mockResolvedValue({ workingDirs: [{ path: cwd }] }),
  preview: vi.fn().mockResolvedValue({
    preview: { base64: 'bytes', contentType: 'image/png', type: 'image' },
    success: true,
  }),
  userId: 'self',
});

describe('assistant message image', () => {
  it('reads a historical CC screenshot from the device on the operation', async () => {
    const ctx = deps();
    await expect(readMessageImage(ctx, 'message', image)).resolves.toMatchObject({ type: 'image' });
    expect(ctx.preview).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'device-A', path: image, workingDirectory: scratchpad }),
    );
  });
  it('resolves a relative Markdown reference against the historical spawn directory', async () => {
    const ctx = deps();
    ctx.findMessage.mockResolvedValue({
      ...message,
      content: '![chart][shot]\n\n[shot]: ./shots/chart.png',
    });
    ctx.findOperation.mockResolvedValue({
      ...operation,
      metadata: { heteroDeviceRoute: { ...route, workingDirectory: cwd } },
    });
    await readMessageImage(ctx, 'message', './shots/chart.png');
    expect(ctx.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'device-A',
        path: cwd + '/shots/chart.png',
        workingDirectory: cwd,
      }),
    );
  });

  it('reads a file URL from a custom registered absolute project path', async () => {
    const ctx = deps();
    const fileUrl = 'file:///custom-project/chart%201.png';
    ctx.findMessage.mockResolvedValue({ ...message, content: `![chart](${fileUrl})` });
    ctx.getDevice.mockResolvedValue({ workingDirs: [{ path: '/custom-project' }] });
    await readMessageImage(ctx, 'message', fileUrl);
    expect(ctx.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/custom-project/chart 1.png',
        workingDirectory: '/custom-project',
      }),
    );
  });

  it('rechecks device visibility in the original workspace scope', async () => {
    const ctx = deps();
    ctx.findOperation.mockResolvedValue({
      ...operation,
      metadata: { heteroDeviceRoute: { ...route, deviceWorkspaceId: 'workspace-A' } },
    });
    ctx.getDevice.mockResolvedValue(undefined);
    await expect(
      readMessageImage({ ...ctx, workspaceId: 'workspace-A' }, 'message', image),
    ).rejects.toThrow();
    expect(ctx.getDevice).toHaveBeenCalledWith('device-A', 'workspace-A');
    expect(ctx.preview).not.toHaveBeenCalled();
  });

  it('never substitutes the topic device when the run has no recorded route', async () => {
    const ctx = deps();
    ctx.findOperation.mockResolvedValue({ ...operation, metadata: {} });
    await expect(readMessageImage(ctx, 'message', image)).rejects.toThrow();
    expect(ctx.preview).not.toHaveBeenCalled();
  });
  it.each([
    'other message image',
    'wrong session',
    'unregistered project',
    'different topic',
    'another personal device owner',
  ])('refuses %s before contacting the node', async (reason) => {
    const ctx = deps();
    if (reason === 'other message image')
      ctx.findMessage.mockResolvedValue({ ...message, content: `\`![chart](${image})\`` });
    if (reason === 'wrong session')
      ctx.findMessage.mockResolvedValue({
        ...message,
        metadata: { ...message.metadata, heteroSessionId: 'other' },
      });
    if (reason === 'unregistered project') ctx.getDevice.mockResolvedValue({ workingDirs: [] });
    if (reason === 'different topic')
      ctx.findOperation.mockResolvedValue({ ...operation, topicId: 'other' });
    if (reason === 'another personal device owner')
      ctx.findOperation.mockResolvedValue({ ...operation, userId: 'other' });
    await expect(readMessageImage(ctx, 'message', image)).rejects.toThrow();
    expect(ctx.preview).not.toHaveBeenCalled();
  });
});
