import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import {
  defaultGetLocalFilePreview,
  defaultGetProjectFileIndex,
  defaultSearchProjectFiles,
  discoverAgentFiles,
  executeDeviceRpc,
} from '@lobechat/device-control';
import type { DeviceSystemInfo } from '@lobechat/device-gateway-client';
import {
  createFileSearchModule,
  editLocalFile,
  getLocalImageMimeType,
  getShellInfo,
  listLocalFiles,
  moveLocalFiles,
  readLocalFile,
  readLocalImageFile,
  runCommand,
  ShellProcessManager,
  writeLocalFile,
} from '@lobechat/local-file-shell';
import { createContentSearchImpl } from '@lobechat/local-file-shell/content-search';
import { LocalSystemExecutionRuntime } from '@lobechat/tool-runtime';

/**
 * `/app/eval-local-system.cjs` of the Docker image: LobeHub's local-system tools for the machine it is
 * started on, which is the task's container. The tools are the packages that `lh` and the desktop app run,
 * without an account or a connection.
 *
 * Requests come in as lines of JSON, `{ id, path, body }`, from `eval.cjs local-system`, and each answer
 * goes back as `{ id, status, body }`. `python/lobehub` connects the two.
 */
const shells = new ShellProcessManager();
const contentSearch = createContentSearchImpl();
const fileSearch = createFileSearchModule();
const logger = { debug() {}, error: console.error, info() {}, warn: console.error };

const SEARCH_LIMIT = 100;
const NO_IMAGES = 'images cannot be shown in this evaluation. Retrying will not help';

const unsupported = async () => {
  throw new Error('The model has no tool for this.');
};

const runtime = new LocalSystemExecutionRuntime({
  discoverAgentFiles: (params) => discoverAgentFiles(params),
  editLocalFile,
  getCommandOutput: async (params) => shells.getOutput(params),
  globFiles: (params) => fileSearch.glob({ ...params, limit: params.limit || SEARCH_LIMIT }),
  grepContent: (params) =>
    contentSearch.grep({ ...params, glob: params.glob ?? params.filePattern }),
  killCommand: async ({ shell_id }) => shells.kill(shell_id),
  listLocalFiles,
  moveLocalFiles,
  readLocalFile: async (params) => {
    const imageType = getLocalImageMimeType(params.path);
    if (!imageType) return readLocalFile(params);
    return readLocalImageFile(params, imageType, {
      describeUploadError: () => NO_IMAGES,
      upload: unsupported,
    });
  },
  readLocalFiles: unsupported,
  renameLocalFile: unsupported,
  runCommand: (params) => runCommand(params, { logger, processManager: shells }),
  searchLocalFiles: (params) =>
    fileSearch.search({ ...params, limit: params.limit || SEARCH_LIMIT }),
  writeFile: writeLocalFile,
});

export const answer = async (route: string, body: any): Promise<unknown> => {
  switch (route) {
    case '/system-info': {
      return { hostname: os.hostname(), systemInfo: await systemInfo() };
    }
    case '/tool-call': {
      return callTool(body);
    }
    case '/rpc': {
      const data = await executeDeviceRpc(body.method, body.params, {
        getLocalFilePreview: defaultGetLocalFilePreview,
        getProjectFileIndex: defaultGetProjectFileIndex,
        searchProjectFiles: defaultSearchProjectFiles,
      });
      return { data, success: true };
    }
    default: {
      throw new Error(`Unknown request ${route}`);
    }
  }
};

const callTool = async (call: { apiName: string; arguments: string; timeout?: number }) => {
  const startedAt = Date.now();
  const args = JSON.parse(call.arguments);
  if (call.timeout !== undefined && !('timeout' in args)) args.timeout = call.timeout;
  const result = await runtime.executeToolCall(call.apiName, args, { trustArgsCwd: true });
  if (!result) throw new Error(`Unknown tool API: ${call.apiName}`);
  const { content, error, state, success } = result;
  return {
    content,
    deviceExecutionTime: Date.now() - startedAt,
    error: error instanceof Error ? error.message : typeof error === 'string' ? error : undefined,
    state,
    success,
  };
};

const systemInfo = async (): Promise<DeviceSystemInfo> => {
  const home = os.homedir();
  return {
    // What the task's programs are built for, which is not always what this node is.
    arch: execFileSync('uname', ['-m'], { encoding: 'utf8' }).trim(),
    defaultShell: (await getShellInfo()).displayName,
    desktopPath: path.join(home, 'Desktop'),
    documentsPath: path.join(home, 'Documents'),
    downloadsPath: path.join(home, 'Downloads'),
    homePath: home,
    musicPath: path.join(home, 'Music'),
    picturesPath: path.join(home, 'Pictures'),
    supportedToolCallTypes: ['tool'],
    userDataPath: path.join(home, '.lobehub'),
    videosPath: path.join(home, 'Videos'),
    workingDirectory: process.cwd(),
  };
};

export const serveLocalSystem = (input: Readable, output: Writable) => {
  const reply = (id: number, status: number, body: unknown) =>
    output.write(`${JSON.stringify({ body, id, status })}\n`);

  const lines = createInterface({ input }).on('line', async (line) => {
    const { body, id, path: route } = JSON.parse(line);
    try {
      reply(id, 200, await answer(route, body));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      reply(id, 200, { content: '', error: message, success: false });
    }
  });
  output.write('{"ready":true}\n');
  return lines;
};
