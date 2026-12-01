export interface InputState {
  /**
   * Measured height of the floating overlay that sits above the ChatInput
   * (TodoProgress + QueueTray). Used by the ChatList scroll container to
   * reserve matching bottom padding so the overlay doesn't cover the
   * latest messages.
   */
  chatInputOverlayHeight: number;

  /**
   * Notices the user closed, latest last: the reply each was about plus why the cache was lost (see
   * `toIdleCacheNoticeKey`). A newer reply restarts the cache, and another reason (switching models
   * after closing the idle one) is a new cost, so either can raise the notice again; switching back
   * to a closed reason keeps it closed.
   */
  dismissedIdleCacheNoticeKeys: readonly string[];

  /**
   * Editor instance (for ChatInput)
   */
  editor: any | null;

  /**
   * Current input message text
   */
  inputMessage: string;

  /**
   * Tools key of the agent as first seen after each reply, by reply id; the reply was sent with
   * them. The next request re-sends the tool list ahead of the conversation, so once the tools
   * differ the provider cannot reuse the cached prefix. Held only in memory, so a change made before
   * the page loaded goes unnoticed; see `recordToolsBaseline`.
   */
  promptCacheToolsBaselines: Readonly<Record<string, string>>;

  /**
   * When set, the next send is deferred to this time instead of running now.
   *
   * Picking a time from the composer only *arms* the send — it does not create
   * anything. The send button stays the single commit action, so "pick a time"
   * and "send" don't become two competing ways to dispatch a turn. UTC ISO.
   */
  scheduledSendAt?: string;
}

export const inputInitialState: InputState = {
  chatInputOverlayHeight: 0,
  dismissedIdleCacheNoticeKeys: [],
  editor: null,
  inputMessage: '',
  promptCacheToolsBaselines: {},
  scheduledSendAt: undefined,
};
