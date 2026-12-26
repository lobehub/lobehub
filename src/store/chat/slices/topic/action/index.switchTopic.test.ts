import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PortalViewType } from '@/store/chat/slices/portal/initialState';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { useChatStore } from '../../../store';
import { setupTopicActions } from './testSetup';

vi.mock('@lobehub/ui', async (importOriginal) =>
  (await import('./testUtils')).mockUi(importOriginal),
);
vi.mock('@/libs/swr', async () => (await import('./testUtils')).mockScopedSwr());
vi.mock('swr', async () => (await import('./testUtils')).mockSwr());
vi.mock('@/services/topic', async () => (await import('./testUtils')).mockTopics());
vi.mock('@/services/message', async () => (await import('./testUtils')).mockMessages());
vi.mock('i18next', async () => (await import('./testUtils')).mockI18n());

setupTopicActions();

describe('topic action', () => {
  describe('switchTopic', () => {
    it('should update activeTopicId and softly revalidate messages', async () => {
      const topicId = 'topic-id';
      const { result } = renderHook(() => useChatStore());

      const revalidateMessagesSpy = vi.spyOn(result.current, 'revalidateMessages');
      // Call the switchTopic action with the topicId
      await act(async () => {
        await result.current.switchTopic(topicId);
      });

      // Verify that the activeTopicId has been updated
      expect(useChatStore.getState().activeTopicId).toBe(topicId);

      // Verify that the refreshMessages was called to update the messages
      expect(revalidateMessagesSpy).toHaveBeenCalled();
    });

    it('should support options object as second parameter', async () => {
      const topicId = 'topic-id';
      const { result } = renderHook(() => useChatStore());

      const revalidateMessagesSpy = vi.spyOn(result.current, 'revalidateMessages');

      // Call with options object (new API)
      await act(async () => {
        await result.current.switchTopic(topicId, { skipRefreshMessage: true });
      });

      expect(useChatStore.getState().activeTopicId).toBe(topicId);
      expect(revalidateMessagesSpy).not.toHaveBeenCalled();
    });

    it('should clear new key data when switching to null (main scope)', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-agent-id';
      const newKey = messageMapKey({ agentId: activeAgentId, topicId: null });

      // Setup initial state with some messages in the new key
      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          activeTopicId: 'existing-topic',
          dbMessagesMap: {
            [newKey]: [{ id: 'msg-1' }, { id: 'msg-2' }] as any,
          },
          messagesMap: {
            [newKey]: [{ id: 'msg-1' }, { id: 'msg-2' }] as any,
          },
          portalStack: [{ type: PortalViewType.Home }],
          showPortal: true,
        });
      });

      const replaceMessagesSpy = vi.spyOn(result.current, 'replaceMessages');

      // Switch to new state (id = null)
      await act(async () => {
        await result.current.switchTopic(null, { skipRefreshMessage: true });
      });

      // Verify replaceMessages was called to clear the new key
      expect(replaceMessagesSpy).toHaveBeenCalledWith([], {
        context: {
          agentId: activeAgentId,
          groupId: undefined,
          scope: 'main',
          topicId: null,
        },
        action: expect.any(String),
      });

      // Verify activeTopicId is now null
      expect(useChatStore.getState().activeTopicId).toBeNull();
      expect(useChatStore.getState().portalStack).toEqual([]);
      expect(useChatStore.getState().showPortal).toBe(false);
    });

    it('should clear new key data when switching to null (group scope)', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-agent-id';
      const activeGroupId = 'test-group-id';

      // Setup initial state with group context
      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          activeGroupId,
          activeTopicId: 'existing-topic',
        });
      });

      const replaceMessagesSpy = vi.spyOn(result.current, 'replaceMessages');

      // Switch to new state with null
      await act(async () => {
        await result.current.switchTopic(null, { skipRefreshMessage: true });
      });

      // Verify replaceMessages was called with group scope
      expect(replaceMessagesSpy).toHaveBeenCalledWith([], {
        context: {
          agentId: activeAgentId,
          groupId: activeGroupId,
          scope: 'group',
          topicId: null,
        },
        action: expect.any(String),
      });
    });

    it('should use explicit scope from options when provided', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-agent-id';

      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          activeTopicId: 'existing-topic',
        });
      });

      const replaceMessagesSpy = vi.spyOn(result.current, 'replaceMessages');

      // Switch to null with explicit scope
      await act(async () => {
        await result.current.switchTopic(null, { skipRefreshMessage: true, scope: 'group' });
      });

      // Verify replaceMessages was called with explicit scope
      expect(replaceMessagesSpy).toHaveBeenCalledWith([], {
        context: expect.objectContaining({
          scope: 'group',
        }),
        action: expect.any(String),
      });
    });

    it('should clear new key data when switching with undefined (same as null)', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-agent-id';

      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          activeTopicId: 'existing-topic',
        });
      });

      const replaceMessagesSpy = vi.spyOn(result.current, 'replaceMessages');

      // Switch with undefined (should clear because id == null matches both null and undefined)
      await act(async () => {
        await result.current.switchTopic(undefined, { skipRefreshMessage: true });
      });

      // replaceMessages SHOULD be called when switching with undefined
      expect(replaceMessagesSpy).toHaveBeenCalledWith([], {
        context: expect.objectContaining({
          agentId: activeAgentId,
          topicId: null,
        }),
        action: expect.any(String),
      });
    });

    it('should not clear new key data when switching to an existing topic', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-agent-id';

      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          activeTopicId: undefined,
        });
      });

      const replaceMessagesSpy = vi.spyOn(result.current, 'replaceMessages');

      // Switch to an existing topic (not new state)
      await act(async () => {
        await result.current.switchTopic('existing-topic-id', { skipRefreshMessage: true });
      });

      // replaceMessages should not be called when switching to existing topic
      expect(replaceMessagesSpy).not.toHaveBeenCalled();
    });

    it('should clear new key data when clearNewKey option is true (even with existing topic)', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-agent-id';
      const newKey = messageMapKey({ agentId: activeAgentId, topicId: null });

      // Setup initial state with some messages in the new key
      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          activeTopicId: undefined,
          dbMessagesMap: {
            [newKey]: [{ id: 'msg-1' }, { id: 'msg-2' }] as any,
          },
          messagesMap: {
            [newKey]: [{ id: 'msg-1' }, { id: 'msg-2' }] as any,
          },
        });
      });

      const replaceMessagesSpy = vi.spyOn(result.current, 'replaceMessages');

      // Switch to an existing topic with clearNewKey option
      await act(async () => {
        await result.current.switchTopic('new-created-topic-id', {
          clearNewKey: true,
          skipRefreshMessage: true,
        });
      });

      // replaceMessages should be called to clear the new key
      expect(replaceMessagesSpy).toHaveBeenCalledWith([], {
        context: {
          agentId: activeAgentId,
          groupId: undefined,
          scope: 'main',
          topicId: null,
        },
        action: expect.any(String),
      });

      // Verify activeTopicId is set to the new topic
      expect(useChatStore.getState().activeTopicId).toBe('new-created-topic-id');
    });

    it('should skip revalidateMessages for superseded overlapping switches', async () => {
      const { result } = renderHook(() => useChatStore());
      const revalidateSpy = vi
        .spyOn(result.current, 'revalidateMessages')
        .mockResolvedValue(undefined);

      // Fire two overlapping switches: the sync body of both runs before
      // either yields, so by the microtask boundary the second has already
      // bumped the epoch and the first should bail out before fetching.
      await act(async () => {
        const p1 = result.current.switchTopic('topic-a');
        const p2 = result.current.switchTopic('topic-b');
        await Promise.all([p1, p2]);
      });

      expect(revalidateSpy).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().activeTopicId).toBe('topic-b');
    });

    describe('onlyIfActiveTopicIn guard', () => {
      it('skips the switch when the user has navigated to another topic', async () => {
        // Regression: a send's continuation calls switchTopic(newTopicId) after
        // the persistence round-trip. If the user switched topics while that
        // await was in flight, the unconditional switch yanked the UI (and the
        // URL) back to the sent topic. The guard must drop the switch instead.
        const { result } = renderHook(() => useChatStore());
        const revalidateSpy = vi
          .spyOn(result.current, 'revalidateMessages')
          .mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeTopicId: 'topic-user-moved-to' });
        });

        await act(async () => {
          await result.current.switchTopic('topic-from-send', {
            clearNewKey: true,
            onlyIfActiveTopicIn: ['topic-from-send'],
            skipRefreshMessage: true,
          });
        });

        // The user's own topic stays active; the stale send continuation is a no-op.
        expect(useChatStore.getState().activeTopicId).toBe('topic-user-moved-to');
        expect(revalidateSpy).not.toHaveBeenCalled();
      });

      it('skips the switch when the user moved to the blank new-conversation view', async () => {
        // Unset is the store's own "no topic" representation, so this also
        // covers the guard's normalization of an unset field to `null`.
        const { result } = renderHook(() => useChatStore());
        vi.spyOn(result.current, 'revalidateMessages').mockResolvedValue(undefined);
        await act(async () => {
          useChatStore.setState({ activeTopicId: undefined });
        });

        await act(async () => {
          await result.current.switchTopic('topic-from-send', {
            clearNewKey: true,
            onlyIfActiveTopicIn: ['topic-from-send'],
            skipRefreshMessage: true,
          });
        });

        expect(useChatStore.getState().activeTopicId).toBeUndefined();
      });

      it('applies the switch when the user is still on the expected topic', async () => {
        const { result } = renderHook(() => useChatStore());
        const revalidateSpy = vi
          .spyOn(result.current, 'revalidateMessages')
          .mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeTopicId: 'topic-from-send' });
        });

        await act(async () => {
          await result.current.switchTopic('topic-from-send', {
            clearNewKey: true,
            onlyIfActiveTopicIn: ['topic-from-send'],
            skipRefreshMessage: true,
          });
        });

        expect(useChatStore.getState().activeTopicId).toBe('topic-from-send');
        // clearNewKey still runs its side effects on an applied switch.
        expect(useChatStore.getState().activeThreadId).toBeUndefined();
        // skipRefreshMessage still suppresses the revalidation on an applied switch.
        expect(revalidateSpy).not.toHaveBeenCalled();
      });

      it('applies the switch when the user sits on any accepted bucket', async () => {
        // A send's topic can live under two ids: the client-minted one before
        // the server confirms it, and the persisted one after the re-key. The
        // guard must accept the conversation while it is on either, otherwise
        // the send's own continuation would be dropped on the normal path.
        const { result } = renderHook(() => useChatStore());
        vi.spyOn(result.current, 'revalidateMessages').mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeTopicId: 'topic-persisted' });
        });

        await act(async () => {
          await result.current.switchTopic('topic-persisted', {
            clearNewKey: true,
            onlyIfActiveTopicIn: ['topic-minted', 'topic-persisted'],
            skipRefreshMessage: true,
          });
        });

        expect(useChatStore.getState().activeTopicId).toBe('topic-persisted');
      });

      it('does not consume the switch epoch when the guard skips', async () => {
        const { result } = renderHook(() => useChatStore());
        const revalidateSpy = vi
          .spyOn(result.current, 'revalidateMessages')
          .mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeTopicId: 'other-topic' });
        });

        // A guarded (skipped) call must not invalidate a concurrent normal
        // switch's pending revalidation: the skipped call returns before the
        // epoch bump, so the epoch only moves for real switches.
        await act(async () => {
          const guarded = result.current.switchTopic('topic-from-send', {
            onlyIfActiveTopicIn: ['topic-from-send'],
            skipRefreshMessage: true,
          });
          const real = result.current.switchTopic('real-topic');
          await Promise.all([guarded, real]);
        });

        expect(useChatStore.getState().activeTopicId).toBe('real-topic');
        expect(revalidateSpy).toHaveBeenCalledTimes(1);
      });

      it('skips the switch when the active agent changed between two blank views', async () => {
        // Regression (Codex P1): the topic guard alone cannot tell two blank
        // views apart — both have `activeTopicId` unset. A send from agent A's
        // blank view whose preflight outlasts the user's navigation to agent
        // B's blank view must NOT adopt A's minted topic in B's UI.
        const { result } = renderHook(() => useChatStore());
        const revalidateSpy = vi
          .spyOn(result.current, 'revalidateMessages')
          .mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeAgentId: 'agent-b', activeTopicId: undefined });
        });

        await act(async () => {
          await result.current.switchTopic('topic-minted-by-send', {
            onlyIfActiveAgentId: 'agent-a',
            onlyIfActiveTopicIn: [null],
            skipRefreshMessage: true,
          });
        });

        expect(useChatStore.getState().activeTopicId).toBeUndefined();
        expect(revalidateSpy).not.toHaveBeenCalled();
      });

      it('applies the switch when the agent and topic both still match', async () => {
        const { result } = renderHook(() => useChatStore());
        vi.spyOn(result.current, 'revalidateMessages').mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeAgentId: 'agent-a', activeTopicId: undefined });
        });

        await act(async () => {
          await result.current.switchTopic('topic-minted-by-send', {
            onlyIfActiveAgentId: 'agent-a',
            onlyIfActiveTopicIn: [null],
            skipRefreshMessage: true,
          });
        });

        expect(useChatStore.getState().activeTopicId).toBe('topic-minted-by-send');
      });

      it('skips the switch when the active group changed between two blank views', async () => {
        const { result } = renderHook(() => useChatStore());
        vi.spyOn(result.current, 'revalidateMessages').mockResolvedValue(undefined);

        await act(async () => {
          useChatStore.setState({ activeGroupId: 'group-b', activeTopicId: undefined });
        });

        await act(async () => {
          await result.current.switchTopic('topic-minted-by-send', {
            onlyIfActiveGroupId: null,
            onlyIfActiveTopicIn: [null],
            skipRefreshMessage: true,
          });
        });

        expect(useChatStore.getState().activeTopicId).toBeUndefined();
      });

      it('still clears the origin _new bucket when the guard drops the switch', async () => {
        // Regression (Codex P1): a dropped switch used to suppress the
        // clearNewKey cleanup too, leaving the send's origin blank bucket
        // stale — and cleaning by the current view would wipe the WRONG
        // conversation's bucket. The cleanup must target the origin.
        const { result } = renderHook(() => useChatStore());
        const replaceSpy = vi.spyOn(result.current, 'replaceMessages');
        const clearPortalSpy = vi.spyOn(result.current, 'clearPortalStack');

        await act(async () => {
          useChatStore.setState({
            activeAgentId: 'agent-b',
            activeGroupId: undefined,
            activeTopicId: 'topic-user-moved-to',
          });
        });

        await act(async () => {
          await result.current.switchTopic('topic-from-send', {
            clearNewKey: true,
            clearNewKeyContext: { agentId: 'agent-a', groupId: null },
            onlyIfActiveTopicIn: ['topic-from-send'],
            skipRefreshMessage: true,
          });
        });

        // Navigation dropped…
        expect(useChatStore.getState().activeTopicId).toBe('topic-user-moved-to');
        // …but the origin conversation's _new bucket was still cleared.
        expect(clearPortalSpy).toHaveBeenCalled();
        expect(replaceSpy).toHaveBeenCalledWith(
          [],
          expect.objectContaining({
            context: expect.objectContaining({ agentId: 'agent-a', topicId: null }),
          }),
        );
      });
    });
  });
});
