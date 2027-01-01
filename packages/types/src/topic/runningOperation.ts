import type { AgentHarness } from '../agent/chatConfig';
import type { SerializedAgentHook } from '../agentHook';

/** Dispatch and cancellation must use the same identity for a child as for the topic owner. */
type TopicOperation = {
  assistantMessageId: string;
  /** Device selected for a notify-based platform task. */
  deviceId?: string;
  /** Personal-device owner used to route dispatch and cancellation through the same principal. */
  deviceUserId?: string;
  /** Workspace principal used for a workspace-enrolled device. */
  deviceWorkspaceId?: string;
  /** Owner of this operation, even after the topic's harness changes. */
  engine?: AgentHarness;
  generation?: number;
  /** Notify-based platform type used to select the cancellation protocol. */
  heteroType?: string | null;
  /**
   * Whether this running heterogeneous operation accepts follow-up messages
   * mid-run, when known at dispatch or reported on its first `stream_start`.
   */
  liveSteer?: boolean;
  /** Runtime scope dimensions paired with `liveSteer` when persisted to `topic.metadata.heteroLiveSteer`. */
  steerScope?: {
    authMode?: string;
    codexAppServer?: boolean;
  };
  /**
   * Serialized lifecycle hooks (onComplete / onError) registered for this run.
   *
   * Persisted so the heterogeneous-agent terminal path can fire them through
   * the same `hookDispatcher` the normal LLM runtime uses, instead of a
   * bespoke single-webhook callback. Read by every hetero terminal site —
   * the CLI exit (`aiAgent.heteroFinish`), the remote-agent `agentNotify`
   * done signal, and a synchronous dispatch failure — so the task lifecycle
   * (`onTopicComplete`) and IM bot completion callbacks fire uniformly.
   *
   * Only hooks carrying a webhook config are serializable (handler closures
   * can't cross a process boundary); queue mode delivers these webhooks while
   * local mode dispatches the in-memory handlers registered at dispatch time.
   */
  hooks?: SerializedAgentHook[];
  operationId: string;
  orchestrationRole?: 'supervisor' | 'member';
  /**
   * True while an async managed-device wake is still waiting to come online
   * before any CLI process has been dispatched. Lets Stop settle the run
   * without demanding exit confirmation from an offline or unstarted device.
   */
  pendingWake?: boolean;
  scope?: string;
  threadId?: string | null;
  turnId?: string;
};

export type TopicRunningOperation = TopicOperation & {
  childOperations?: TopicOperation[];
  /**
   * When this run claimed the topic, as an ISO string. This marker gates every
   * background existing-topic start (`TopicModel.tryReserveTaskCallback`), so
   * without a liveness stamp a run that dies before clearing it holds the
   * topic hostage forever.
   *
   * Optional for back-compat: markers written before this field existed carry
   * no stamp and cannot be proven live.
   */
  startedAt?: string;
};
