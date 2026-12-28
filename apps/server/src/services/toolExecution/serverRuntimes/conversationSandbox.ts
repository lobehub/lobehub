import type { ISandboxService } from '@lobechat/builtin-tool-cloud-sandbox';

import { UserModel } from '@/database/models/user';
import { visitorFileOwner } from '@/database/utils/visitorFile';
import { FileService } from '@/server/services/file';
import { createSandboxService, resolveSandboxSessionConfig } from '@/server/services/sandbox';

import type { ToolExecutionContext } from '../types';
import { resolveContentWorkspaceId } from './resolveWorkspaceScope';
import { createSandboxMarketService } from './sandboxMarket';

export type SandboxToolContext = ToolExecutionContext &
  Required<Pick<ToolExecutionContext, 'serverDB' | 'topicId' | 'userId'>>;

/** The sandbox of a tool call's conversation: every tool of the run works in the same one. */
export const openConversationSandbox = async (
  context: SandboxToolContext,
): Promise<{ sandbox: ISandboxService; workspaceId: string | undefined }> => {
  // Read market accessToken from DB so server-side sandbox runtime can authenticate.
  let accessToken: string | undefined;
  try {
    const userModel = new UserModel(context.serverDB, context.userId);
    const settings = await userModel.getUserSettings();
    accessToken = (settings?.market as any)?.accessToken;
  } catch {
    // non-fatal — MarketService will fall back to trustedClientToken
  }

  // The workspace this run belongs to. `context.workspaceId` is empty on the
  // dispatch and resume paths, which is most of them: a workspace agent's
  // tool call then resolved its topic in the personal scope, found nothing,
  // and ran ephemeral — the conversation said "Lobehub Dev" while `pwd`
  // answered `/workspace` and the clone went somewhere nothing reads.
  //
  // Recovered once and used for everything this runtime builds, because the
  // danger is not the recovery but a disagreement: the claim signs a
  // directory that the token's identity must also name, or an organization's
  // files mount inside a personal session. `creds.ts` recovers the same way.
  const workspaceId = await resolveContentWorkspaceId(context);

  // Persistence for this run: the entitlement that goes on the trust token,
  // and the topic's own preferences that go on each request.
  const session = await resolveSandboxSessionConfig({
    forExecution: true,
    isShareVisitorRun: Boolean(context.agentShareVisitor),
    serverDB: context.serverDB,
    topicId: context.topicId,
    userId: context.userId,
    workspaceId,
  });

  const marketService = createSandboxMarketService(
    context,
    accessToken,
    workspaceId,
    session.claim,
  );
  const visitor = visitorFileOwner(context.agentShareVisitor);
  const owner = visitor ?? { userId: context.userId, workspaceId };
  const sandbox = createSandboxService({
    agentShareVisitor:
      context.agentShareVisitor && !visitor
        ? {
            shareId: context.agentShareVisitor.shareId,
            visitorUserId: context.agentShareVisitor.visitorUserId,
          }
        : undefined,
    fileService: new FileService(context.serverDB, owner.userId, owner.workspaceId),
    marketService,
    sandboxCwd: session.cwd,
    sandboxInitialization: session.initialization,
    sandboxInstanceId: session.environment,
    sandboxMode: session.mode,
    sandboxSpecification: session.specification,
    sandboxWorkingDir: session.workingDir,
    serverDB: context.serverDB,
    topicId: context.topicId,
    userId: context.userId,
    visitorFileOwner: visitor,
  });

  return { sandbox, workspaceId };
};
