import type { ToolExecuteData } from '@lobechat/agent-gateway-client';

import type { TurnServices } from './services';

/** A call somebody other than this server has to go on with. */
export interface OpenCall {
  call?: ToolExecuteData;
  /** Unix ms by which a tool of the browser has to answer. */
  deadline?: number;
  dispatchId: string;
  kind: 'tool_execute' | 'tool_input_required';
  toolCallId?: string;
  toolMessageId: string;
}

/** `GetViewResponse.view_json`. A turn that waits only has the first four. */
export interface TurnView {
  attemptId?: string;
  generation?: number;
  historyRev?: number;
  messageId: string;
  model?: string;
  openCalls?: OpenCall[];
  provider?: string;
  status: 'running' | 'waiting';
  stepIndex: number;
  text?: string;
}

/** What Go knows of a turn. Undefined without a record of it. */
export async function readView(
  view: TurnServices['view'],
  turnId: string,
  visibility: 'owner' | 'visitor' = 'owner',
) {
  const found = await view({ turnId, visibility });
  if (!found.found) return;
  const live: Partial<TurnView> = found.viewJson ? JSON.parse(found.viewJson) : {};
  return { ...live, phase: found.phase, viewSeq: Number(found.viewSeq) };
}
