import {
  defaultGetLocalFilePreview,
  defaultGetProjectFileIndex,
  defaultSearchProjectFiles,
  type DeviceControlDeps,
} from '@lobechat/device-control';
import { listHeterogeneousAgentModels } from '@lobechat/heterogeneous-agents/models';

import { listDeviceMcpTools, readDeviceMcpUiResource } from '../../device/mcp';
import { visitorFences } from '../../device/visitorFence';

/** The device RPCs that need nothing of the connection they arrive on. */
export const connectionlessDeviceControlDeps = {
  endVisitorSessions: (target) => visitorFences.endSessions(target),
  getLocalFilePreview: defaultGetLocalFilePreview,
  getProjectFileIndex: defaultGetProjectFileIndex,
  listHeterogeneousAgentModels: (params) =>
    listHeterogeneousAgentModels({ ...params, env: { ...process.env, ...params.env } }),
  // A server that can't reach an MCP server itself lists its tools here
  listMcpTools: listDeviceMcpTools,
  listVisitorDirectories: (params) => visitorFences.list(params),
  // ...and reads the MCP Apps view of a result its call produced here
  readMcpUiResource: readDeviceMcpUiResource,
  removeVisitorDirectory: (target) => visitorFences.clear(target),
  runVisitorFencedRpc: (params) => visitorFences.executeRpc(params),
  searchProjectFiles: defaultSearchProjectFiles,
} satisfies Partial<DeviceControlDeps>;
