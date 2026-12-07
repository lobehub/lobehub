import { TRPCError } from '@trpc/server';
import { z } from 'zod';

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

import { connectorWriteProcedure } from './procedures';

/**
 * Connecting the Feishu CLI connector, in two device-flow steps the client
 * drives (begin returns a link to show as a QR code, the client polls):
 *
 * 1. `feishuCliAppBegin` / `feishuCliAppPoll`: scan to create a Feishu app in
 *    the user's tenant with the connector's user scopes. On success the app is
 *    saved on the user's personal `feishu` connector; its secret never leaves
 *    the server.
 * 2. `feishuCliUserBegin` / `feishuCliUserPoll`: the user authorizes that app,
 *    which yields the user token `lark-cli` runs with. On success the
 *    connector is `connected`.
 *
 * The connector is always personal, also when called from a workspace: Feishu
 * authorizes one person, and their runs use their own Feishu.
 */
const personalModel = (ctx: { serverDB: LobeChatDatabase; userId: string }) =>
  createFeishuCliConnectorModel(ctx.serverDB, ctx.userId);

export const connectorFeishuCliRouter = router({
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

      const model = await personalModel(ctx);
      const connectorId = await saveFeishuCliApp(model, {
        appId: result.appId,
        appSecret: result.appSecret,
        brand: result.brand,
        openId: result.openId,
      });
      return { brand: result.brand, connectorId, status: 'success' as const };
    }),

  feishuCliUserBegin: connectorWriteProcedure.mutation(async ({ ctx }) => {
    const model = await personalModel(ctx);
    const connector = await findFeishuCliConnector(model);
    const app = connector && readFeishuAppCredentials(connector);
    if (!app)
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Create the Feishu app first' });

    return beginFeishuUserAuthorization(app, FEISHU_CLI_AUTHORIZATION_SCOPE);
  }),

  feishuCliUserPoll: connectorWriteProcedure
    .input(z.object({ deviceCode: z.string() }))
    .query(async ({ ctx, input }) => {
      const model = await personalModel(ctx);
      const connector = await findFeishuCliConnector(model);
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
