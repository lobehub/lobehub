import { Hono } from 'hono';

import { getAllScopePermissions } from '@/utils/rbac';

import { routeDoc } from '../common/openapi';
import { zValidator } from '../common/validator';
import { EvalContextController } from '../controllers/eval-context.controller';
import { PluginController } from '../controllers/plugin.controller';
import { requireAuth } from '../middleware/auth';
import { requireAnyPermission } from '../middleware/permission-check';
import { DeletedResourceSchema } from '../types/common.type';
import { EvalPaginationSchema } from '../types/eval-resource.type';
import { InstalledPluginListSchema, PluginIdentifierParamSchema } from '../types/plugin.type';

export const PluginsRoutes = new Hono();
PluginsRoutes.get(
  '/',
  routeDoc({
    data: InstalledPluginListSchema,
    summary: 'List installed plugins in the current workspace or personal scope',
    tags: ['plugins'],
  }),
  requireAuth,
  requireAnyPermission(getAllScopePermissions('AGENT_READ')),
  zValidator('query', EvalPaginationSchema),
  async (c) => new EvalContextController().listPlugins(c),
);

const requireWrite = requireAnyPermission(getAllScopePermissions('AGENT_UPDATE'));

PluginsRoutes.delete(
  '/:identifier',
  routeDoc({
    data: DeletedResourceSchema,
    errors: [404],
    operationId: 'plugins.uninstall',
    summary: 'Uninstall a plugin',
    tags: ['plugins'],
  }),
  requireAuth,
  requireWrite,
  zValidator('param', PluginIdentifierParamSchema),
  async (c) => new PluginController().uninstallPlugin(c),
);
