import type {
  AgentSignalSourceEventInput,
  AgentSignalSourceType,
} from '@lobechat/agent-signal/source';

import { lambdaClient } from '@/libs/trpc/client';

type ClientGatewaySourceType = Extract<AgentSignalSourceType, `client.${string}`>;

type ClientGatewaySourceEventInput<TSourceType extends ClientGatewaySourceType> =
  AgentSignalSourceEventInput<TSourceType>;

export interface ListAgentSignalReceiptsParams {
  agentId: string;
  cursor?: number;
  limit?: number;
  sinceCreatedAt?: number;
  topicId: string;
}

export interface RollbackAgentSignalReceiptParams {
  agentDocumentId?: string;
  /** Skill receipts only. */
  documentId?: string;
  /** Skill receipts only. */
  historyId?: string;
  receiptId: string;
}

export interface SkillCaptureParams {
  agentId: string;
  topicId: string;
}

class AgentSignalService {
  /** Whether the end of the topic should offer to save its repeated workflow as a skill. */
  getSkillCaptureSuggestion = async (params: SkillCaptureParams) => {
    return lambdaClient.agentSignal.getSkillCaptureSuggestion.query(params);
  };

  /** Saves the topic's repeated workflow as a skill (one background run). */
  captureSkill = async (params: SkillCaptureParams) => {
    return lambdaClient.agentSignal.captureSkill.mutate(params);
  };

  dismissSkillCapture = async (params: SkillCaptureParams) => {
    return lambdaClient.agentSignal.dismissSkillCapture.mutate(params);
  };

  listReceipts = async (params: ListAgentSignalReceiptsParams) => {
    return lambdaClient.agentSignal.listReceipts.query(params);
  };

  rollbackReceipt = async (params: RollbackAgentSignalReceiptParams) => {
    return lambdaClient.agentSignal.rollbackReceipt.mutate(params);
  };

  emitSourceEvent = async (payload: ClientGatewaySourceEventInput<ClientGatewaySourceType>) => {
    return lambdaClient.agentSignal.emitSourceEvent.mutate(payload);
  };

  emitClientGatewaySourceEvent = async <TSourceType extends ClientGatewaySourceType>(
    payload: ClientGatewaySourceEventInput<TSourceType>,
  ) => {
    return this.emitSourceEvent({
      ...payload,
      timestamp: payload.timestamp ?? Date.now(),
    });
  };
}

export const agentSignalService = new AgentSignalService();
