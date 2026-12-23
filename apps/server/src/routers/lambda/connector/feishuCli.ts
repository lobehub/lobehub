import { getFeishuCliConnectionState } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { ConnectorModel } from '@/database/models/connector';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';
import {
  beginFeishuAppRegistration,
  pollFeishuAppRegistration,
} from '@/server/services/bot/platforms/feishu/registration';
import {
  beginFeishuUserAuthorization,
  createFeishuCliConnectorModel,
  FEISHU_CLI_APP_ADDONS,
  FEISHU_CLI_AUTHORIZATION_SCOPE,
  findFeishuCliConnector,
  pollFeishuUserAuthorization,
  readFeishuAppCredentials,
  saveFeishuCliApp,
  saveFeishuCliUserTokens,
} from '@/server/services/connector/feishuCli';
import { removeByConnector } from '@/server/services/inboundWebhook/lifecycle';

import { connectorProcedure, connectorWriteProcedure } from './procedures';

/**
 * Connecting the Feishu CLI connector, in two device-flow steps the client
 * drives (begin returns a link to show as a QR code, the client polls):
 *
 * 1. `feishuCliAppBegin` / `feishuCliAppPoll`: scan to create a Feishu app in
 *    the user's tenant with the connector's user scopes. On success the app is
 *    saved on the caller's `feishu` connector; its secret never leaves
 *    the server.
 * 2. `feishuCliUserBegin` / `feishuCliUserPoll`: the user authorizes that app,
 *    which yields the user token `lark-cli` runs with. On success the
 *    connector is `connected`.
 *
 * The connector lives in the scope it is connected from, like every other
 * connector: in a workspace the first member's row is shared with the
 * workspace, and a member connecting after that gets a private row (see
 * `saveFeishuCliApp`). These procedures act on the caller's own row only;
 * sharing or unsharing it goes through `connector.update`.
 */
const scopedModel = (ctx: {
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}) => createFeishuCliConnectorModel(ctx.serverDB, ctx.userId, ctx.workspaceId);

const findOwn = (model: ConnectorModel, ctx: { userId: string }) =>
  findFeishuCliConnector(model, ctx.userId);

export const connectorFeishuCliRouter = router({
  /** Disconnect: remove the caller's own row with the app secret and user tokens. */
  feishuCliDisconnect: connectorWriteProcedure.mutation(async ({ ctx }) => {
    const model = await scopedModel(ctx);
    const connector = await findOwn(model, ctx);
    if (!connector) return;
    await removeByConnector(
      ctx.serverDB,
      { userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
      connector.id,
    );
    await model.delete(connector.id);
  }),

  /**
   * The caller's own Feishu connection in the current scope, and whether the
   * workspace shares it (`visibility`).
   */
  feishuCliStatus: connectorProcedure.query(async ({ ctx }) => {
    const model = await scopedModel(ctx);
    const connector = await findOwn(model, ctx);
    return {
      connectorId: connector?.id ?? null,
      state: getFeishuCliConnectionState(connector),
      visibility: connector?.visibility ?? null,
    };
  }),

  feishuCliAppBegin: connectorWriteProcedure.mutation(async () =>
    beginFeishuAppRegistration(
      { desc: 'Lets LobeHub agents use Feishu as you', name: 'LobeHub · {user}' },
      FEISHU_CLI_APP_ADDONS,
    ),
  ),

  feishuCliAppPoll: connectorWriteProcedure
    .input(z.object({ brand: z.enum(['feishu', 'lark']).optional(), deviceCode: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await pollFeishuAppRegistration(input.deviceCode, input.brand);
      if (result.status !== 'success') return result;

      const model = await scopedModel(ctx);
      const connectorId = await saveFeishuCliApp(model, ctx.userId, {
        appId: result.appId,
        appSecret: result.appSecret,
        brand: result.brand,
        openId: result.openId,
      });
      return { brand: result.brand, connectorId, status: 'success' as const };
    }),

  feishuCliUserBegin: connectorWriteProcedure.mutation(async ({ ctx }) => {
    const model = await scopedModel(ctx);
    const connector = await findOwn(model, ctx);
    const app = connector && readFeishuAppCredentials(connector);
    if (!app)
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Create the Feishu app first' });

    return beginFeishuUserAuthorization(app, FEISHU_CLI_AUTHORIZATION_SCOPE);
  }),

  feishuCliUserPoll: connectorWriteProcedure
    .input(z.object({ deviceCode: z.string() }))
    .query(async ({ ctx, input }) => {
      const model = await scopedModel(ctx);
      const connector = await findOwn(model, ctx);
      const app = connector && readFeishuAppCredentials(connector);
      if (!connector || !app)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Create the Feishu app first',
        });

      const result = await pollFeishuUserAuthorization(app, input.deviceCode);
      if (result.status !== 'success') return result;

      await saveFeishuCliUserTokens(model, connector, app, result.tokens);
      return { connectorId: connector.id, status: 'success' as const };
    }),
});
