import { agentDocumentIndex } from './agentDocumentIndex';
import { agentIdentity } from './agentIdentity';
import { agentRunContext } from './agentRunContext';
import { agentRunSlots } from './agentRunSlots';
import { agentSignal } from './agentSignal';
import { agentStats } from './agentStats';
import { agentToolResults } from './agentToolResults';
import { botDeferred } from './botDeferred';
import { botReply } from './botReply';
import { botWake } from './botWake';
import { channelWatch } from './channelWatch';
import { connectorOAuth } from './connectorOAuth';
import { contextReplay } from './contextReplay';
import { deviceSystemInfo } from './deviceSystemInfo';
import { edgeConfig } from './edgeConfig';
import { ephemeralSandbox } from './ephemeralSandbox';
import { gitHubRefs } from './gitHubRefs';
import { heteroActivity } from './heteroActivity';
import { heteroCallerTools } from './heteroCallerTools';
import { heteroControl } from './heteroControl';
import { heteroTraceLog } from './heteroTraceLog';
import { inboundWebhook } from './inboundWebhook';
import { linear } from './linear';
import {
  managedCredentialCommand,
  managedCredentialRun,
  managedHandExecEnv,
  ownCredentialCommand,
  ownCredentialRun,
  ownHandExecEnv,
} from './managedCredentialCommand';
import { mcpDeviceRelay } from './mcpDeviceRelay';
import { modelWait } from './modelWait';
import { openapi } from './openapi';
import { pageCollab } from './pageCollab';
import { qqPassive } from './qqPassive';
import { sandboxContext } from './sandboxContext';
import { skillIndex } from './skillIndex';
import { skillTools } from './skillTools';
import { steerQueue } from './steerQueue';
import { taskRunDelivery } from './taskRunDelivery';
import { threadStartFence } from './threadStartFence';
import { topicSummaryBreaker } from './topicSummaryBreaker';
import { topicSummaryLease } from './topicSummaryLease';
import { tweets } from './tweets';
import { workspaceRescan } from './workspaceRescan';

/** Business Redis API. Providers, keys and expiry policy stay inside each domain. */
export const redisService = {
  agentDocumentIndex,
  agentIdentity,
  agentRunContext,
  agentRunSlots,
  agentToolResults,
  agentSignal,
  agentStats,
  botDeferred,
  botReply,
  botWake,
  channelWatch,
  connectorOAuth,
  contextReplay,
  deviceSystemInfo,
  edgeConfig,
  ephemeralSandbox,
  gitHubRefs,
  heteroActivity,
  heteroCallerTools,
  heteroControl,
  heteroTraceLog,
  inboundWebhook,
  linear,
  managedCredentialCommand,
  managedCredentialRun,
  managedHandExecEnv,
  mcpDeviceRelay,
  modelWait,
  openapi,
  ownCredentialCommand,
  ownCredentialRun,
  ownHandExecEnv,
  pageCollab,
  qqPassive,
  sandboxContext,
  skillIndex,
  skillTools,
  steerQueue,
  taskRunDelivery,
  threadStartFence,
  topicSummaryBreaker,
  topicSummaryLease,
  tweets,
  workspaceRescan,
};
