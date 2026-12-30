import { toast } from '@lobehub/ui';
import { t } from 'i18next';
import { type StateCreator } from 'zustand';

import { aiAgentService } from '@/services/aiAgent';
import { useChatStore } from '@/store/chat';

import { type State } from '../../initialState';

export interface InputAction {
  /**
   * Cleanup input state
   */
  cleanupInput: () => void;

  /**
   * Commit the armed scheduled send: persist the composer's turn as a `scheduled`
   * topic that the backend cron fires at {@link State.scheduledSendAt}.
   *
   * Called from the send handler instead of `sendMessage` — nothing runs now, so
   * this deliberately does not go through the agent runtime.
   *
   * Returns whether the schedule was persisted. The send handler keeps the
   * composer intact until it is: scheduling is one rejectable round-trip (the
   * chosen time may have just gone past, the request may fail) and — unlike a
   * normal send — there is no message row to recover the text from afterwards.
   *
   * `target` pins the agent and time captured when Send was pressed: the request
   * may resume after the composer moved to another agent or armed another time,
   * and neither may retarget this turn or be disarmed by it.
   */
  commitScheduledSend: (
    message: string,
    files?: { id: string }[],
    target?: { agentId?: string; runAt?: string },
  ) => Promise<boolean>;

  /**
   * Close the prompt-cache notice until a newer reply arrives or the cache is lost for another
   * reason; `key` comes from `toIdleCacheNoticeKey`.
   */
  dismissIdleCacheNotice: (key: string) => void;

  /**
   * Fill the composer with editable text and move focus to the editor.
   */
  fillInputMessage: (message: string) => void;

  /**
   * Fill the composer with a prompt template such as an opening question: its `[[hint]]`
   * parts become slots to type over, the first one selected.
   */
  fillInputTemplate: (template: string) => void;

  /**
   * Report the floating overlay height (TodoProgress + QueueTray) so the
   * ChatList scroll container can reserve matching bottom padding.
   */
  setChatInputOverlayHeight: (height: number) => void;

  /**
   * Set the editor instance
   */
  setEditor: (editor: any) => void;

  /**
   * Replace the agent tools recorded per reply; the composer builds the map with
   * `recordToolsBaseline`. See `promptCacheToolsBaselines`.
   */
  setPromptCacheToolsBaselines: (baselines: Readonly<Record<string, string>>) => void;

  /** Arm (or, with `undefined`, disarm) a deferred send. */
  setScheduledSendAt: (runAt?: string) => void;

  /**
   * Update the input message
   */
  updateInputMessage: (message: string) => void;
}

export const inputSlice: StateCreator<State & InputAction, [], [], InputAction> = (set, get) => ({
  cleanupInput: () => {
    set({
      chatInputOverlayHeight: 0,
      editor: null,
      inputMessage: '',
      scheduledSendAt: undefined,
    });
    // Also clear ChatStore's mainInputEditor
    useChatStore.setState({ mainInputEditor: null });
  },

  commitScheduledSend: async (message, files, target) => {
    const { context, scheduledSendAt: armedAt } = get();
    const agentId = target ? target.agentId : context.agentId;
    const scheduledSendAt = target ? target.runAt : armedAt;
    if (!scheduledSendAt || !agentId || !message.trim()) return false;

    const fileIds = (files ?? []).map((file) => file.id);

    try {
      await aiAgentService.scheduleAgentRun({
        agentId,
        fileIds: fileIds.length > 0 ? fileIds : undefined,
        prompt: message,
        runAt: scheduledSendAt,
      });
    } catch (error) {
      // The composer still holds the text and the attachments — the send handler
      // clears it only on a `true` return — so the user can retry, or pick a new
      // time if this one went past while they were typing. Stay armed: the chip
      // is the only thing telling them the next Send is still a scheduled one.
      console.error('[commitScheduledSend] failed:', error);
      toast.error(t('input.schedule.failed', { ns: 'chat' }));
      return false;
    }

    // Disarm only now that the turn is parked: a live chip would otherwise claim
    // the NEXT message is scheduled too. A time picked while the request was
    // pending belongs to the next message and stays armed.
    if (get().scheduledSendAt === scheduledSendAt) set({ scheduledSendAt: undefined });

    // Surface the new topic in the sidebar, where it renders with a clock.
    await useChatStore.getState().refreshTopic();
    toast.success(
      t('input.schedule.scheduled', {
        ns: 'chat',
        time: new Date(scheduledSendAt).toLocaleString(undefined, {
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          month: '2-digit',
        }),
      }),
    );

    return true;
  },

  dismissIdleCacheNotice: (key) => {
    // A handful of replies and reasons: older ones belong to conversations long left behind.
    set((s) => ({
      dismissedIdleCacheNoticeKeys: [...s.dismissedIdleCacheNoticeKeys, key].slice(-20),
    }));
  },

  fillInputMessage: (message) => {
    const { editor } = get();

    set({ inputMessage: '' });
    editor?.setDocument('text', '');
    set({ inputMessage: message });
    editor?.setDocument('text', message);
    editor?.focus();
  },

  fillInputTemplate: (template) => {
    const { editor } = get();

    set({ inputMessage: template });
    editor?.setTemplate(template);
    editor?.focus();
  },

  setChatInputOverlayHeight: (height) => {
    if (get().chatInputOverlayHeight === height) return;
    set({ chatInputOverlayHeight: height });
  },

  setEditor: (editor) => {
    set({ editor });
    // Sync to ChatStore's mainInputEditor for error recovery in sendMessage
    useChatStore.setState({ mainInputEditor: editor });
  },

  setPromptCacheToolsBaselines: (baselines) => {
    set({ promptCacheToolsBaselines: baselines });
  },

  setScheduledSendAt: (runAt) => {
    set({ scheduledSendAt: runAt });
  },

  updateInputMessage: (message) => {
    set({ inputMessage: message });
  },
});
