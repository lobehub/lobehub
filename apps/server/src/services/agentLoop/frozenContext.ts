import type { ChatStreamPayload } from '@lobechat/model-runtime';

import type { Material, Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { operationMediaCapabilities } from '../aiAgent/pipeline/operationInitSlots';
import { version } from './sources';
import type { ToolAnchor } from './toolAnchors';

/** The values for the placeholders in the instructions of device tools. */
export interface PromptDevice {
  id: string;
  systemInfo: Record<string, string>;
}

export type FrozenContext = {
  anchors?: ToolAnchor[];
  /** Whether and at which window the history of this turn is compacted. */
  compression?: { enabled: boolean; maxWindowToken?: number };
  /** The device this turn runs on, as it described itself at the start. */
  device?: PromptDevice;
  instructions?: string;
  modelParameters: Partial<ChatStreamPayload>;
  mediaCapabilities?: ReturnType<typeof operationMediaCapabilities>;
  /** Whether this model is given back the thinking of its earlier steps. */
  replayReasoning?: boolean;
  workingDirectory?: string;
};

export function frozenContext(plan?: Pick<Plan, 'contextJson'>): FrozenContext | undefined {
  return plan?.contextJson ? JSON.parse(plan.contextJson) : undefined;
}

export function operationModelConfig(plan: Plan, model: string, provider: string) {
  const mediaCapabilities = frozenContext(plan)?.mediaCapabilities;
  return { model, provider, ...(mediaCapabilities && { mediaCapabilities }) };
}

export function instructionVersion(materials: Material[], contextJson?: string) {
  return version(contextJson ? [materials, contextJson] : materials);
}
