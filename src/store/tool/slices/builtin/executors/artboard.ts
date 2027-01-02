import { ArtboardApiName, ArtboardIdentifier } from '@lobechat/builtin-tool-artboard';
import type { BuiltinToolContext, BuiltinToolResult, ToolAfterCallContext } from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';

import { artboardService } from '@/services/artboard';
import { stashWorkIntent } from '@/utils/clientWorkIntentStash';

/**
 * Boards and their files live on the server, so a run the browser executes sends each call to
 * `artboard.runAgentTool`, which runs the same runtime a server run uses.
 */
class ArtboardExecutor extends BaseExecutor<typeof ArtboardApiName> {
  readonly identifier = ArtboardIdentifier;
  protected readonly apiEnum = ArtboardApiName;

  askArtboardQuestion = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.askArtboardQuestion, params, ctx);

  checkArtboard = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.checkArtboard, params, ctx);

  createArtboard = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.createArtboard, params, ctx);

  listArtboardComments = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.listArtboardComments, params, ctx);

  listArtboards = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.listArtboards, params, ctx);

  readArtboard = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.readArtboard, params, ctx);

  readArtboardFile = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.readArtboardFile, params, ctx);

  replyArtboardComment = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.replyArtboardComment, params, ctx);

  resolveArtboardComment = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.resolveArtboardComment, params, ctx);

  updateArtboard = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.updateArtboard, params, ctx);

  writeArtboardFiles = (params: unknown, ctx?: BuiltinToolContext) =>
    this.run(ArtboardApiName.writeArtboardFiles, params, ctx);

  // Refreshes the board cache after server and browser runs alike, whether or not a card or
  // board is mounted (Works page, fullscreen board).
  onAfterCall = async ({ apiName, result }: ToolAfterCallContext) => {
    const { onArtboardToolResult } = await import('@/features/Artboard/data/onArtboardToolResult');
    await onArtboardToolResult({ apiName, result });
  };

  private run = async (
    apiName: string,
    params: unknown,
    ctx?: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      const { intent, output } = await artboardService.runAgentTool(apiName, params, {
        agentId: ctx?.agentId,
        threadId: ctx?.threadId ?? undefined,
        topicId: ctx?.topicId ?? undefined,
      });
      if (intent) stashWorkIntent(ctx?.toolCallId, intent);

      const content = output.content || 'Artboard tool returned no content';
      if (!output.success) {
        return {
          content,
          error: { body: output.error, message: content, type: 'PluginServerError' },
          state: output.state,
          success: false,
        };
      }
      return { content, state: output.state, success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: `Failed to run ${apiName}: ${message}`,
        error: { message, type: 'ArtboardToolFailed' },
        success: false,
      };
    }
  };
}

export const artboardExecutor = new ArtboardExecutor();
