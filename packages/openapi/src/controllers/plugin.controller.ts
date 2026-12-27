import type { Context } from 'hono';

import { BaseController } from '../common/base.controller';
import { PluginRestService } from '../services/plugin.service';

export class PluginController extends BaseController {
  private async getService(c: Context) {
    const db = await this.getDatabase();
    return new PluginRestService(
      db,
      this.getUserId(c),
      this.getWorkspaceId(c),
      c.get('workspaceRole') || undefined,
    );
  }

  async uninstallPlugin(c: Context) {
    try {
      const { identifier } = this.getParams<{ identifier: string }>(c);
      return this.success(
        c,
        await (await this.getService(c)).uninstallPlugin(identifier),
        'Plugin uninstalled',
      );
    } catch (error) {
      return this.handleError(c, error);
    }
  }
}
