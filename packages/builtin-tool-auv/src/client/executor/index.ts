import { formatAuvContent } from '@lobechat/device-control/computer-use';
import type { BuiltinToolResult } from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';

import { AUV_HELP_ARGV, withAuvCommandHint } from '../../commands';
import { withAuvRepeatSignal } from '../../repeatSignal';
import { AuvApiName, AuvIdentifier, type AuvRunCommandParams } from '../../types';

class AuvExecutor extends BaseExecutor<typeof AuvApiName> {
  readonly identifier = AuvIdentifier;
  protected readonly apiEnum = AuvApiName;

  /**
   * Triggering workflow: {@link BaseExecutor.invoke} -> `runCommand`
   * -> Electron `auv.runCommand`; preserve CLI failures in the tool result.
   */
  runCommand = async (params: AuvRunCommandParams): Promise<BuiltinToolResult> =>
    withAuvRepeatSignal(
      params,
      await withAuvCommandHint(await this.run(params), () => this.run({ argv: AUV_HELP_ARGV })),
    );

  private async run(params: AuvRunCommandParams): Promise<BuiltinToolResult & { content: string }> {
    try {
      const { electronAuvService } = await import('@/services/electron/auv');
      const result = await electronAuvService.runCommand(params);
      return {
        content: formatAuvContent(result),
        ...(result.exitCode !== 0 && {
          error: {
            body: result.output,
            message: result.stderr || `Computer Use exited with code ${result.exitCode}`,
            type: 'PluginServerError',
          },
        }),
        state: result,
        success: result.exitCode === 0,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: message,
        error: { body: error, message, type: 'PluginServerError' },
        success: false,
      };
    }
  }
}

export const auvExecutor = new AuvExecutor();
