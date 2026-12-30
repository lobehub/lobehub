import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  chainNextMessageSuggestion,
  NEXT_MESSAGE_SUGGESTION_PROMPT_VERSION,
  NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME,
  parseNextMessageSuggestion,
} from '@lobechat/prompts';
import { type OpenAIChatMessage, RequestTrigger } from '@lobechat/types';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';
import { type StateCreator } from 'zustand/vanilla';

import { aiChatService } from '@/services/aiChat';

import { createDevtools } from '../middleware/createDevtools';
import { expose } from '../middleware/expose';

/** By now the user is writing or has left, and a hung call must not stay open. */
const TIMEOUT_MS = 20_000;

/**
 * Why a suggestion went away unused:
 * - `esc`: the user closed it, the only explicit "no"
 * - `off`: the user turned suggestions off
 * - `sent`: another message went out, or the reply was redone
 */
export type NextMessageDismissReason = 'esc' | 'off' | 'sent';

export interface NextMessageSuggestion {
  /** When it was first on screen; unset suggestions report no feedback. */
  shownAt?: number;
  text: string;
  tracingId?: string;
  /** The user message whose reply this follows; a newer one makes it stale. */
  turnId: string;
  /** When the user first wrote over it. It is back once they clear the input. */
  typedAt?: number;
}

export interface RequestNextMessageParams {
  agentId?: string;
  messages: OpenAIChatMessage[];
  model: string;
  provider: string;
  topicId: string;
  turnId: string;
}

interface NextMessageSuggestionState {
  /** One suggestion per conversation (`messageMapKey`), for its latest reply. */
  suggestions: Record<string, NextMessageSuggestion>;
}

interface NextMessageSuggestionAction {
  /** The user took the suggestion. Returns its text for the caller to fill in. */
  accept: (conversationKey: string) => string | undefined;
  /** Take the suggestion away, or stop the one still being predicted. */
  dismiss: (conversationKey: string, reason: NextMessageDismissReason) => void;
  markShown: (conversationKey: string) => void;
  /** The user wrote something of their own while it was on screen. */
  markTyped: (conversationKey: string) => void;
  /** Predict the next message once. Resolves silently when there is none or the call fails. */
  request: (conversationKey: string, params: RequestNextMessageParams) => Promise<void>;
}

export type NextMessageSuggestionStore = NextMessageSuggestionState & NextMessageSuggestionAction;

const reportFeedback = (
  suggestion: NextMessageSuggestion,
  signal: 'negative' | 'neutral' | 'positive',
  source: string,
  endedAt = Date.now(),
) => {
  const { shownAt, text, tracingId } = suggestion;
  // Never seen, so neither taken nor turned down: it must not dilute the acceptance rate.
  if (!tracingId || shownAt === undefined) return;

  aiChatService
    .recordTracingFeedback({
      data: { length: text.length, visibleMs: endedAt - shownAt },
      signal,
      source,
      tracingId,
    })
    .catch((error) => {
      console.warn('[NextMessageSuggestion] recordFeedback failed', error);
    });
};

const createStore: StateCreator<
  NextMessageSuggestionStore,
  [['zustand/devtools', never]],
  [],
  NextMessageSuggestionStore
> = (set, get) => {
  const inFlight = new Map<string, AbortController>();

  /** Stop the running prediction and take the shown one off the conversation. */
  const take = (conversationKey: string): NextMessageSuggestion | undefined => {
    inFlight.get(conversationKey)?.abort();
    inFlight.delete(conversationKey);

    const { [conversationKey]: taken, ...rest } = get().suggestions;
    if (taken) set({ suggestions: rest }, false, 'nextMessageSuggestion/take');
    return taken;
  };

  const mark = (conversationKey: string, change: Partial<NextMessageSuggestion>, name: string) =>
    set(
      (state) => ({
        suggestions: {
          ...state.suggestions,
          [conversationKey]: { ...state.suggestions[conversationKey], ...change },
        },
      }),
      false,
      `nextMessageSuggestion/${name}`,
    );

  return {
    accept: (conversationKey) => {
      const taken = take(conversationKey);
      if (!taken) return;

      reportFeedback(taken, 'positive', 'next_message_tab');
      return taken.text;
    },

    dismiss: (conversationKey, reason) => {
      const taken = take(conversationKey);
      if (!taken) return;

      // Told apart here, not while typing: the user may still clear the input and take it.
      if (reason === 'sent' && taken.typedAt !== undefined) {
        reportFeedback(taken, 'neutral', 'next_message_typing', taken.typedAt);
        return;
      }
      reportFeedback(taken, reason === 'esc' ? 'negative' : 'neutral', `next_message_${reason}`);
    },

    markShown: (conversationKey) => {
      const suggestion = get().suggestions[conversationKey];
      if (!suggestion || suggestion.shownAt !== undefined) return;

      mark(conversationKey, { shownAt: Date.now() }, 'markShown');
    },

    markTyped: (conversationKey) => {
      const suggestion = get().suggestions[conversationKey];
      if (suggestion?.shownAt === undefined || suggestion.typedAt !== undefined) return;

      mark(conversationKey, { typedAt: Date.now() }, 'markTyped');
    },

    request: async (conversationKey, { agentId, messages, model, provider, topicId, turnId }) => {
      get().dismiss(conversationKey, 'sent');

      const chain = chainNextMessageSuggestion(messages);
      if (!chain) return;

      const controller = new AbortController();
      inFlight.set(conversationKey, controller);
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

      try {
        const result = (await aiChatService.generateJSON(
          {
            messages: chain.messages,
            metadata: { topicId, trigger: RequestTrigger.NextMessageSuggestion },
            model,
            provider,
            schema: chain.schema,
            tracing: {
              agentId,
              promptVersion: NEXT_MESSAGE_SUGGESTION_PROMPT_VERSION,
              scenario: TRACING_SCENARIOS.NextMessageSuggestion,
              schemaName: NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME,
              topicId,
            },
          },
          controller,
        )) as { data?: { message?: unknown } | null; tracingId?: string } | null;

        const text = parseNextMessageSuggestion(result?.data?.message);
        // A send, a redo or a newer reply took over while this one was running.
        if (!text || inFlight.get(conversationKey) !== controller) return;

        set(
          (state) => ({
            suggestions: {
              ...state.suggestions,
              [conversationKey]: { text, tracingId: result?.tracingId, turnId },
            },
          }),
          false,
          'nextMessageSuggestion/ready',
        );
      } catch (error) {
        // Nobody asked for this guess, so its failure is not shown to anyone.
        if (!controller.signal.aborted) console.warn('[NextMessageSuggestion] failed', error);
      } finally {
        clearTimeout(timeout);
        if (inFlight.get(conversationKey) === controller) inFlight.delete(conversationKey);
      }
    },

    suggestions: {},
  };
};

const devtools = createDevtools('nextMessageSuggestion');

export const useNextMessageSuggestionStore = createWithEqualityFn<NextMessageSuggestionStore>()(
  devtools(createStore),
  shallow,
);

expose('nextMessageSuggestion', useNextMessageSuggestionStore);
