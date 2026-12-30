/**
 * This file contains the root router of Lobe Chat tRPC-backend
 */
import { accountDeletionRouter } from '@/business/server/lambda-routers/accountDeletion';
import { agentAvailabilityRouter } from '@/business/server/lambda-routers/agentAvailability';
import { agentDatabaseRouter } from '@/business/server/lambda-routers/agentDatabase';
import { agentShareRouter } from '@/business/server/lambda-routers/agentShare';
import { artifactShareRouter } from '@/business/server/lambda-routers/artifactShare';
import { channelRouter } from '@/business/server/lambda-routers/channel';
import { contactRouter } from '@/business/server/lambda-routers/contact';
import { fileEditorRouter } from '@/business/server/lambda-routers/fileEditor';
import { fileShareRouter } from '@/business/server/lambda-routers/fileShare';
import { pageShareRouter } from '@/business/server/lambda-routers/pageShare';
import { referralRouter } from '@/business/server/lambda-routers/referral';
import { shareChatRouter } from '@/business/server/lambda-routers/shareChat';
import { spendRouter } from '@/business/server/lambda-routers/spend';
import { storageOverageRouter } from '@/business/server/lambda-routers/storageOverage';
import { subscriptionRouter } from '@/business/server/lambda-routers/subscription';
import { taskTemplateRouter } from '@/business/server/lambda-routers/taskTemplate';
import { topUpRouter } from '@/business/server/lambda-routers/topUp';
import { waitlistRouter } from '@/business/server/lambda-routers/waitlist';
import { workspaceRouter } from '@/business/server/lambda-routers/workspace';
import { workspaceAuditLogRouter } from '@/business/server/lambda-routers/workspaceAuditLog';
import { workspaceCreditsRouter } from '@/business/server/lambda-routers/workspaceCredits';
import { workspaceCredsRouter } from '@/business/server/lambda-routers/workspaceCreds';
import { workspaceDataRouter } from '@/business/server/lambda-routers/workspaceData';
import { workspaceMemberRouter } from '@/business/server/lambda-routers/workspaceMember';
import { workspaceTeamRouter } from '@/business/server/lambda-routers/workspaceTeam';
import { workspaceUsageRouter } from '@/business/server/lambda-routers/workspaceUsage';
import { publicProcedure, router } from '@/libs/trpc/lambda';
import { goAgentRuntimeApi } from '@/server/services/goAgentRuntime/turn/api';

import { a2uiRouter } from './a2ui';
import { acceptanceRouter } from './acceptance';
import { acceptanceCommentRouter } from './acceptanceComment';
import { agentRouter } from './agent';
import { agentAccountRouter } from './agentAccount';
import { agentBotProviderRouter } from './agentBotProvider';
import { agentBotWakeRouter } from './agentBotWake';
import { agentDocumentRouter } from './agentDocument';
import { agentEvalRouter } from './agentEval';
import { agentEvalExternalRouter } from './agentEvalExternal';
import { agentGroupRouter } from './agentGroup';
import { agentInboxRouter } from './agentInbox';
import { agentLabelRouter } from './agentLabel';
import { agentNotifyRouter } from './agentNotify';
import { agentQuotaRouter } from './agentQuota';
import { agentRunBoardRouter } from './agentRunBoard';
import { agentSignalRouter } from './agentSignal';
import { agentSkillRegistryRouter } from './agentSkillRegistry';
import { agentSkillsRouter } from './agentSkills';
import { agentSteerQueueRouter } from './agentSteerQueue';
import { agentTraceRouter } from './agentTrace';
import { aiAgentRouter } from './aiAgent';
import { aiChatRouter } from './aiChat';
import { aiModelRouter } from './aiModel';
import { aiProviderRouter } from './aiProvider';
import { apiKeyRouter } from './apiKey';
import { artboardRouter } from './artboard';
import { asrRouter } from './asr';
import { authRouter } from './auth';
import { botMessageRouter } from './botMessage';
import { briefRouter } from './brief';
import { canvasRouter } from './canvas';
import { changelogRouter } from './changelog';
import { chunkRouter } from './chunk';
import { codexHostedLoginRouter } from './codexHostedLogin';
import { comfyuiRouter } from './comfyui';
import { composioRouter } from './composio';
import { configRouter } from './config';
import { connectorRouter } from './connector';
import { dashboardRouter } from './dashboard';
import { deviceRouter } from './device';
import { deviceMetricRouter } from './deviceMetric';
import { documentRouter } from './document';
import { documentCommentRouter } from './documentComment';
import { documentLikeRouter } from './documentLike';
import { environmentRouter } from './environment';
import { expertiseRouter } from './expertise';
import { exporterRouter } from './exporter';
import { favoriteRouter } from './favorite';
import { fileRouter } from './file';
import { followUpActionRouter } from './followUpAction';
import { generationRouter } from './generation';
import { generationBatchRouter } from './generationBatch';
import { generationTopicRouter } from './generationTopic';
import { goalRouter } from './goal';
import { goalShareRouter } from './goalShare';
import { homeRouter } from './home';
import { imageRouter } from './image';
import { importerRouter } from './importer';
import { inboundWebhookRouter } from './inboundWebhook';
import { klavisRouter } from './klavis';
import { knowledgeRouter } from './knowledge';
import { knowledgeBaseRouter } from './knowledgeBase';
import { linearRouter } from './linear';
import { linkPreviewRouter } from './linkPreview';
import { liveSurfaceRouter } from './liveSurface';
import { llmGenerationTracingRouter } from './llmGenerationTracing';
import { marketRouter } from './market';
import { mcpElicitationRouter } from './mcpElicitation';
import { meetingRouter } from './meeting';
import { messageRouter } from './message';
import { messengerRouter } from './messenger';
import { metricRouter } from './metric';
import { musicRouter } from './music';
import { notebookRouter } from './notebook';
import { notificationRouter } from './notification';
import { oauthAppRouter } from './oauthApp';
import { oauthDeviceFlowRouter } from './oauthDeviceFlow';
import { pluginRouter } from './plugin';
import { projectRouter } from './project';
import { projectReviewRouter } from './projectReview';
import { projectWorkingDirectoryRouter } from './projectWorkingDirectory';
import { pushTokenRouter } from './pushToken';
import { ragEvalRouter } from './ragEval';
import { recentRouter } from './recent';
import { resourcePermissionRouter } from './resourcePermission';
import { resourceTransferRequestRouter } from './resourceTransferRequest';
import { sandboxStorageRouter } from './sandboxStorage';
import { scmRouter } from './scm';
import { searchRouter } from './search';
import { sessionRouter } from './session';
import { sessionGroupRouter } from './sessionGroup';
import { shareRouter } from './share';
import { taskRouter } from './task';
import { taskLabelRouter } from './taskLabel';
import { threadRouter } from './thread';
import { topicRouter } from './topic';
import { topicCommentRouter } from './topicComment';
import { trashRouter } from './trash';
import { ttsRouter } from './tts';
import { uploadRouter } from './upload';
import { usageRouter } from './usage';
import { userRouter } from './user';
import { userMemoriesRouter } from './userMemories';
import { userMemoryRouter } from './userMemory';
import { userSkillRouter } from './userSkill';
import { vaultRouter } from './vault';
import { verifyRouter } from './verify';
import { videoRouter } from './video';
import { webBrowsingRouter } from './webBrowsing';
import { widgetRouter } from './widget';
import { workRouter } from './work';
import { workspaceUserSettingsRouter } from './workspaceUserSettings';

export const lambdaRouter = router({
  mcpElicitation: mcpElicitationRouter,
  acceptance: acceptanceRouter,
  acceptanceComment: acceptanceCommentRouter,
  agent: agentRouter,
  agentAccount: agentAccountRouter,
  agentBotProvider: agentBotProviderRouter,
  agentBotWake: agentBotWakeRouter,
  agentNotify: agentNotifyRouter,
  botMessage: botMessageRouter,
  agentDatabase: agentDatabaseRouter,
  agentDocument: agentDocumentRouter,
  agentEval: agentEvalRouter,
  agentEvalExternal: agentEvalExternalRouter,
  agentLabel: agentLabelRouter,
  agentSkillRegistry: agentSkillRegistryRouter,
  agentSkills: agentSkillsRouter,
  environment: environmentRouter,
  favorite: favoriteRouter,
  sandboxStorage: sandboxStorageRouter,
  agentTrace: agentTraceRouter,
  expertise: expertiseRouter,
  agentRunBoard: agentRunBoardRouter,
  agentInbox: agentInboxRouter,
  agentSignal: agentSignalRouter,
  goAgentRuntime: goAgentRuntimeApi,
  agentSteerQueue: agentSteerQueueRouter,
  a2ui: a2uiRouter,
  artboard: artboardRouter,
  canvas: canvasRouter,
  changelog: changelogRouter,
  channel: channelRouter,
  contact: contactRouter,
  brief: briefRouter,
  aiAgent: aiAgentRouter,
  aiChat: aiChatRouter,
  aiModel: aiModelRouter,
  agentAvailability: agentAvailabilityRouter,
  agentQuota: agentQuotaRouter,
  agentShare: agentShareRouter,
  aiProvider: aiProviderRouter,
  apiKey: apiKeyRouter,
  asr: asrRouter,
  auth: authRouter,
  tts: ttsRouter,
  chunk: chunkRouter,
  codexHostedLogin: codexHostedLoginRouter,
  comfyui: comfyuiRouter,
  config: configRouter,
  connector: connectorRouter,
  dashboard: dashboardRouter,
  device: deviceRouter,
  deviceMetric: deviceMetricRouter,
  document: documentRouter,
  documentComment: documentCommentRouter,
  documentLike: documentLikeRouter,
  exporter: exporterRouter,
  file: fileRouter,
  followUpAction: followUpActionRouter,
  generation: generationRouter,
  generationBatch: generationBatchRouter,
  generationTopic: generationTopicRouter,
  goal: goalRouter,
  goalShare: goalShareRouter,
  group: agentGroupRouter,
  healthcheck: publicProcedure.query(() => "i'm live!"),
  home: homeRouter,
  image: imageRouter,
  inboundWebhook: inboundWebhookRouter,
  importer: importerRouter,
  composio: composioRouter,

  klavis: klavisRouter,
  knowledge: knowledgeRouter,
  knowledgeBase: knowledgeBaseRouter,
  linear: linearRouter,
  linkPreview: linkPreviewRouter,
  liveSurface: liveSurfaceRouter,
  llmGenerationTracing: llmGenerationTracingRouter,
  market: marketRouter,
  meeting: meetingRouter,
  message: messageRouter,
  messenger: messengerRouter,
  metric: metricRouter,
  music: musicRouter,
  notebook: notebookRouter,
  notification: notificationRouter,
  oauthApp: oauthAppRouter,
  oauthDeviceFlow: oauthDeviceFlowRouter,
  plugin: pluginRouter,
  project: projectRouter,
  projectReview: projectReviewRouter,
  projectWorkingDirectory: projectWorkingDirectoryRouter,
  pushToken: pushTokenRouter,
  ragEval: ragEvalRouter,
  recent: recentRouter,
  resourcePermission: resourcePermissionRouter,
  resourceTransferRequest: resourceTransferRequestRouter,
  search: searchRouter,
  scm: scmRouter,
  session: sessionRouter,
  sessionGroup: sessionGroupRouter,
  share: shareRouter,
  shareChat: shareChatRouter,
  task: taskRouter,
  taskLabel: taskLabelRouter,
  thread: threadRouter,
  topic: topicRouter,
  trash: trashRouter,
  topicComment: topicCommentRouter,
  upload: uploadRouter,
  usage: usageRouter,
  user: userRouter,
  userMemories: userMemoriesRouter,
  userMemory: userMemoryRouter,
  userSkill: userSkillRouter,
  vault: vaultRouter,
  verify: verifyRouter,
  video: videoRouter,
  webBrowsing: webBrowsingRouter,
  widget: widgetRouter,
  work: workRouter,
  workspace: workspaceRouter,
  workspaceAuditLog: workspaceAuditLogRouter,
  workspaceCreds: workspaceCredsRouter,
  workspaceCredits: workspaceCreditsRouter,
  workspaceData: workspaceDataRouter,
  workspaceMember: workspaceMemberRouter,
  workspaceTeam: workspaceTeamRouter,
  workspaceUsage: workspaceUsageRouter,
  workspaceUserSettings: workspaceUserSettingsRouter,
  accountDeletion: accountDeletionRouter,
  artifactShare: artifactShareRouter,
  fileEditor: fileEditorRouter,
  fileShare: fileShareRouter,
  pageShare: pageShareRouter,
  referral: referralRouter,
  spend: spendRouter,
  storageOverage: storageOverageRouter,
  subscription: subscriptionRouter,
  taskTemplate: taskTemplateRouter,
  topUp: topUpRouter,
  waitlist: waitlistRouter,
});

export type LambdaRouter = typeof lambdaRouter;
