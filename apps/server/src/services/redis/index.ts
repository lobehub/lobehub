import { agentAvailability } from './agentAvailability';
import { agentDocumentIndex } from './agentDocumentIndex';
import { agentIdentity } from './agentIdentity';
import { agentRunContext } from './agentRunContext';
import { agentRunSlots } from './agentRunSlots';
import { agentSignal } from './agentSignal';
import { agentToolResults } from './agentToolResults';
import { botDeferred } from './botDeferred';
import { botReply } from './botReply';
import { botWake } from './botWake';
import { channelWatch } from './channelWatch';
import { connectorOAuth } from './connectorOAuth';
import { contextReplay } from './contextReplay';
import { credsInputRequest } from './credsInputRequest';
import { deviceSystemInfo } from './deviceSystemInfo';
import { edgeConfig } from './edgeConfig';
import { ephemeralSandbox } from './ephemeralSandbox';
import { gitHubRefs } from './gitHubRefs';
import { heteroControl } from './heteroControl';
import { heteroTraceLog } from './heteroTraceLog';
import { inboundWebhook } from './inboundWebhook';
import { linear } from './linear';
import { managedCredentialCommand, managedCredentialRun } from './managedCredentialCommand';
import { mcpDeviceRelay } from './mcpDeviceRelay';
import { openapi } from './openapi';
import { pageCollab } from './pageCollab';
import { qqPassive } from './qqPassive';
import { sandboxContext } from './sandboxContext';
import { skillIndex } from './skillIndex';
import { skillTools } from './skillTools';
import { steerQueue } from './steerQueue';
import { taskRunDelivery } from './taskRunDelivery';
import { threadStartFence } from './threadStartFence';
import { tweets } from './tweets';
import { workspaceRescan } from './workspaceRescan';

/** Business Redis API. Providers, keys and expiry policy stay inside each domain. */
export const redisService = {
  agentAvailability,
  agentDocumentIndex,
  agentIdentity,
  agentRunContext,
  agentRunSlots,
  agentToolResults,
  agentSignal,
  botDeferred,
  botReply,
  botWake,
  channelWatch,
  connectorOAuth,
  contextReplay,
  credsInputRequest,
  deviceSystemInfo,
  edgeConfig,
  ephemeralSandbox,
  gitHubRefs,
  heteroControl,
  heteroTraceLog,
  inboundWebhook,
  linear,
  managedCredentialCommand,
  managedCredentialRun,
  mcpDeviceRelay,
  openapi,
  pageCollab,
  qqPassive,
  sandboxContext,
  skillIndex,
  skillTools,
  steerQueue,
  taskRunDelivery,
  threadStartFence,
  tweets,
  workspaceRescan,
};
