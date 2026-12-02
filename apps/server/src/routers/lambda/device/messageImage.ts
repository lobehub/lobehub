import type { DeviceLocalFilePreviewResult } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { isAbsolute, resolve } from 'pathe';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

import type { AgentOperationModel } from '@/database/models/agentOperation';
import type { DeviceModel } from '@/database/models/device';
import type { MessageModel } from '@/database/models/message';
import { readHeteroDeviceRoute } from '@/server/services/aiAgent/pipeline/heteroDispatch/deviceRoute';
import { isPathWithinRoot } from '@/server/services/deviceGateway';
import { messageImagePath } from '@/utils/messageImagePath';

import { claudeCodeProjectKeys } from '../deviceWorkspaceGuard';

const parser = unified().use(remarkParse);

const containsImage = (content: string, path: string) => {
  const tree = parser.parse(content);
  const references = new Set<string>();
  let found = false;
  visit(tree, ['image', 'imageReference'], (node) => {
    if (node.type === 'image' && messageImagePath(node.url) === path) found = true;
    if (node.type === 'imageReference') references.add(node.identifier);
  });
  if (!found && references.size) {
    visit(tree, 'definition', (node) => {
      if (references.delete(node.identifier) && messageImagePath(node.url) === path) found = true;
    });
  }
  return found;
};

const unavailable = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Message image unavailable' });

type PreviewRequest = {
  deviceId: string;
  messageImage: { scratchpad: boolean };
  path: string;
  userId: string;
  workingDirectory: string;
  workspaceId?: string;
};

interface Dependencies {
  findMessage: MessageModel['findById'];
  findOperation: AgentOperationModel['findOwnOperationById'];
  getDevice: (
    id: string,
    workspaceId?: string,
  ) => ReturnType<DeviceModel['findPersonalByDeviceId']>;
  preview: (request: PreviewRequest) => Promise<DeviceLocalFilePreviewResult>;
  userId: string;
  workspaceId?: string;
}

export const readMessageImage = async (deps: Dependencies, messageId: string, src: string) => {
  const path = messageImagePath(src);
  if (!path) throw unavailable();
  const message = await deps.findMessage(messageId);
  const operationId = message?.metadata?.operationId;
  if (
    !message?.topicId ||
    message.role !== 'assistant' ||
    !operationId ||
    !containsImage(message.content ?? '', path)
  )
    throw unavailable();
  const operation = await deps.findOperation(operationId);
  const route = readHeteroDeviceRoute(operation?.metadata);
  if (
    !operation ||
    operation.topicId !== message.topicId ||
    operation.agentId !== message.agentId ||
    !route
  )
    throw unavailable();

  // A workspace topic can run on a personal device. Only the user who ran it can
  // read that device; workspace membership alone grants no personal-device access.
  if (
    route.deviceWorkspaceId
      ? route.deviceWorkspaceId !== deps.workspaceId
      : operation.userId !== deps.userId ||
        (route.deviceUserId && route.deviceUserId !== deps.userId)
  )
    throw unavailable();
  const device = await deps.getDevice(route.deviceId, route.deviceWorkspaceId);
  if (!device) throw unavailable();
  const roots = (device.workingDirs ?? [])
    .flatMap(({ path, git }) => [path, git?.activeWorktree])
    .concat(device.defaultCwd ?? [])
    .filter((root): root is string => !!root);
  const cwd = route.workingDirectory;
  let absolute = path;
  if (!isAbsolute(path)) {
    if (!cwd) throw unavailable();
    absolute = resolve(cwd, path);
    if (!isPathWithinRoot(cwd, absolute)) throw unavailable();
  }
  const scratch = /^(\/(?:private\/)?tmp\/claude-\d+\/([^/]+)\/([\da-f-]{36})\/scratchpad)\//i.exec(
    absolute,
  );
  let workingDirectory: string | undefined;
  if (scratch) {
    // Older operations did not store cwd. Their encoded project key still
    // has to match a directory currently registered on the original device.
    if (cwd && !roots.some((root) => isPathWithinRoot(root, cwd))) throw unavailable();
    const projects = cwd ? [cwd] : roots;
    if (
      route.heteroType !== 'claude-code' ||
      scratch[3] !== message.metadata?.heteroSessionId ||
      absolute.split('/').some((part) => part === '.' || part === '..') ||
      !projects.some((root) => claudeCodeProjectKeys(root).includes(scratch[2]!))
    )
      throw unavailable();
    workingDirectory = scratch[1];
  } else {
    workingDirectory = roots.find((root) => isPathWithinRoot(root, absolute));
  }
  if (!workingDirectory) throw unavailable();
  const result = await deps.preview({
    deviceId: route.deviceId,
    messageImage: { scratchpad: !!scratch },
    path: absolute,
    userId: deps.userId,
    workingDirectory,
    workspaceId: route.deviceWorkspaceId,
  });
  if (!result.success || result.preview?.type !== 'image') throw unavailable();
  return result.preview;
};
