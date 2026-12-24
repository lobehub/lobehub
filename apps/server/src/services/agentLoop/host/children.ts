import type {
  CancelVirtualSubAgentParams,
  CancelVirtualSubAgentResult,
  ExecSubAgentResult,
  ExecVirtualSubAgentParams,
} from '@lobechat/types';

import type {
  ExecGroupMemberParams,
  ExecGroupMemberResult,
} from '@/server/services/agentRuntime/types';

import type { HostOperation } from './operation';
import type { ToolRunFacts } from './runtime';

/** The parent of a child turn. */
export interface ChildParent {
  /** Goes into the child's scope. Go answers this call when the child ends. */
  dispatchId: string;
  operation: HostOperation;
  /** The parent's own facts, for what a child takes over from its parent. */
  run: ToolRunFacts;
}

/**
 * Assembles the context of a child turn and starts it. A repeated `turnId`
 * must return the first result, because a call can be sent more than once.
 *
 * Neither function writes a row of the parent. The tool row and the anchors
 * are Go's, and a child must not rely on an anchor being there yet.
 */
export interface ChildLauncher {
  cancelSubAgent: (
    params: CancelVirtualSubAgentParams,
    parent: ChildParent,
  ) => Promise<CancelVirtualSubAgentResult>;
  startMember: (
    params: ExecGroupMemberParams & { turnId: string },
    parent: ChildParent,
  ) => Promise<ExecGroupMemberResult>;
  startSubAgent: (
    params: ExecVirtualSubAgentParams & { turnId: string },
    parent: ChildParent,
  ) => Promise<ExecSubAgentResult>;
  /**
   * Stops what these calls started and has not ended. Throws when that is not
   * certain, and can be repeated.
   */
  stopStarted: (parent: HostOperation, dispatchIds: string[]) => Promise<void>;
}
