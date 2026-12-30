import { businessDeviceRouter } from '@/business/server/lambda-routers/device';
import { mergeRouters, router } from '@/libs/trpc/lambda';

import { workspaceDeviceWorkingDirProcedures } from '../deviceWorkspaceWorkingDirs';
import { agentsRouter } from './agents';
import { execGrantsRouter } from './execGrants';
import { gitRouter } from './git';
import { operateRouter } from './operate';
import { projectFilesRouter } from './projectFiles';
import { registryRouter } from './registry';
import { deviceRunContextRouter } from './runContext';
import { shellCommandRouter } from './shellCommand';
import { streamGrantsRouter } from './streamGrants';
import { workspaceRouter } from './workspace';

export const deviceRouter = mergeRouters(
  agentsRouter,
  registryRouter,
  gitRouter,
  projectFilesRouter,
  operateRouter,
  deviceRunContextRouter,
  execGrantsRouter,
  shellCommandRouter,
  streamGrantsRouter,
  workspaceRouter,
  router({
    ...workspaceDeviceWorkingDirProcedures,
  }),
  businessDeviceRouter,
);
