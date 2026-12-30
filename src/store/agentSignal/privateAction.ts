import { REALTIME_USER_TOPICS } from '@lobechat/const';

import { createReplicaSlice, recordLens } from '@/libs/replica';
import { agentSignalService } from '@/services/agentSignal';
import type { StoreSetter } from '@/store/types';

import { type AgentSignalState } from './initialState';
import {
  AGENT_SIGNAL_RECEIPT_LIMIT,
  agentSignalReceiptsKey,
  agentSignalReceiptsResource,
  type AgentSignalReceiptView,
  mergeReceiptRefresh,
} from './projection';
import { nextReceiptPollMs, type ReceiptPollWindow } from './receiptPolling';
import { syncReceiptSkillChanges } from './skillSync';

type Setter = StoreSetter<AgentSignalState>;

export class AgentSignalPrivateAction {
  readonly receipts;
  /**
   * Consecutive polls per entry that brought no new receipt — polling backoff
   * bookkeeping only, never data, so it is not scoped to an identity.
   */
  readonly emptyRefreshes = new Map<string, number>();
  /**
   * Entries whose next read must be a full head: a topic opened again. An
   * incremental read only returns receipts newer than the head, so it never
   * carries a change to an older one (an Undo from another tab or device).
   */
  readonly fullHeadPending = new Set<string>();
  /**
   * Per entry, the polling window opened when new work started in its topic. Receipts land
   * after the turn that caused them; with push off this window is how a topic finds them.
   */
  readonly pollWindows = new Map<string, ReceiptPollWindow>();

  constructor(set: Setter, get: () => AgentSignalState) {
    this.receipts = createReplicaSlice(agentSignalReceiptsResource, {
      actionPrefix: 'agentSignalReceipts',
      fetcher: async (params) => {
        const key = agentSignalReceiptsKey(params);
        // Only a list the server answered this session may be extended
        // incrementally, and only while its topic stays open: a persisted one
        // can miss receipts and status changes made since, so the first read
        // after a reload or a revisit fetches the full head.
        const isConfirmed = get().agentSignalReceiptsReplica.entries[key]?.source === 'server';
        const isFullHead = this.fullHeadPending.has(key) || !isConfirmed;
        const sinceCreatedAt = isFullHead
          ? undefined
          : get().agentSignalReceiptsMap[key]?.[0]?.createdAt;

        // What the topic showed before this read: receipts beyond it are new.
        // A topic read for the first time has no baseline, and its skills tab
        // fetches its own list anyway.
        const previous = get().agentSignalReceiptsMap[key];

        const result = await agentSignalService.listReceipts({
          ...params,
          limit: AGENT_SIGNAL_RECEIPT_LIMIT,
          ...(sinceCreatedAt === undefined ? {} : { sinceCreatedAt }),
        });
        // Only a full head that answered settles the reopen: a failed one
        // leaves the intent for the retry.
        if (isFullHead) this.fullHeadPending.delete(key);

        const emptyRefreshes =
          result.receipts.length === 0 ? (this.emptyRefreshes.get(key) ?? 0) + 1 : 0;
        this.emptyRefreshes.set(key, emptyRefreshes);
        const window = this.pollWindows.get(key);
        if (window)
          window.nextMs = nextReceiptPollMs({
            emptyRefreshes,
            now: Date.now(),
            startedAt: window.startedAt,
          });

        // Agent Signal changes skills on the server; a new skill receipt is the
        // only word of it this client gets, so refresh what that skill feeds.
        if (previous) void syncReceiptSkillChanges(previous, result.receipts);

        if (sinceCreatedAt === undefined) return result.receipts;
        // Merge into what is on screen now: a rollback may have patched a row
        // while the request was in flight.
        const current: AgentSignalReceiptView[] = get().agentSignalReceiptsMap[key] ?? [];
        return mergeReceiptRefresh(current, result.receipts);
      },
      get,
      live: {
        // Read when the slice writes, so the wait set above is the one used next.
        fallbackMs: (_data, params) =>
          this.pollWindows.get(agentSignalReceiptsKey(params))?.nextMs ?? 0,
        // The server announces every receipt it stores, so while push is live the window's
        // short polls give way to the safety net.
        topics: [{ kind: 'user', topic: REALTIME_USER_TOPICS.agentSignal }],
      },
      set,
      stateKey: 'agentSignalReceiptsReplica',
      view: recordLens<AgentSignalState, AgentSignalReceiptView[]>('agentSignalReceiptsMap'),
    });
  }
}
