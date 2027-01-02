import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type GroupPanelPage = 'files' | 'flow' | 'outputs' | 'profile' | 'timeline';
/** A page of the group, or one of its people. */
export type GroupPanelTab = GroupPanelPage | `member:${string}`;

export const memberTab = (agentId: string): GroupPanelTab => `member:${agentId}`;
export const memberOfTab = (tab: GroupPanelTab): string | undefined =>
  tab.startsWith('member:') ? tab.slice('member:'.length) : undefined;

interface GroupFlowPanelState {
  /** Thread of a member whose question is on screen in place of the composer. */
  askingThreadId?: string;
  /** Step list or canvas in the flow tab. */
  flowView: 'canvas' | 'list';
  open: boolean;
  openTabs: GroupPanelTab[];
  /** Result shown in full in the outputs tab; the latest one when unset. */
  outputId?: string;
  /** Row picked in the timeline, by the message that carries the result. */
  selectedMemberId?: string;
  /** Step opened inside the flow tab. */
  stepId?: string;
  tab: GroupPanelTab;
}

interface GroupFlowPanelActions {
  back: () => void;
  close: () => void;
  closeTab: (tab: GroupPanelTab) => void;
  /** Keep only this tab open. */
  keepTab: (tab: GroupPanelTab) => void;
  openMember: (messageId: string) => void;
  openOutput: (messageId?: string) => void;
  openStep: (stepId: string) => void;
  openTab: (tab: GroupPanelTab) => void;
  setAskingThread: (threadId?: string) => void;
  setFlowView: (view: GroupFlowPanelState['flowView']) => void;
  toggle: () => void;
}

const initialState: GroupFlowPanelState = {
  flowView: 'list',
  open: false,
  openTabs: ['flow', 'timeline', 'outputs'],
  tab: 'flow',
};

const withTab = (tabs: GroupPanelTab[], tab: GroupPanelTab) =>
  tabs.includes(tab) ? tabs : [...tabs, tab];

/** What the side panel of a group shows. The conversation stays where it is. */
export const useGroupPanelStore = create<GroupFlowPanelActions & GroupFlowPanelState>()(
  persist(
    (set, get) => ({
      ...initialState,
      back: () => set({ stepId: undefined }),
      close: () => set({ open: false }),
      closeTab: (tab) =>
        set((s) => {
          const index = s.openTabs.indexOf(tab);
          const openTabs = s.openTabs.filter((item) => item !== tab);
          if (openTabs.length === 0) return { open: false, openTabs };
          if (s.tab !== tab) return { openTabs };
          return {
            openTabs,
            stepId: undefined,
            tab: openTabs[Math.min(Math.max(index, 0), openTabs.length - 1)],
          };
        }),
      keepTab: (tab) => set({ openTabs: [tab], tab }),
      openMember: (selectedMemberId) => {
        get().openTab('timeline');
        set({ selectedMemberId });
      },
      openOutput: (outputId) => {
        get().openTab('outputs');
        set({ outputId });
      },
      openStep: (stepId) => {
        get().openTab('flow');
        set({ stepId });
      },
      openTab: (tab) =>
        set((s) => ({
          open: true,
          openTabs: withTab(s.openTabs, tab),
          stepId: undefined,
          tab,
        })),
      setAskingThread: (askingThreadId) => set({ askingThreadId }),
      setFlowView: (flowView) => set({ flowView }),
      toggle: () =>
        set((s) =>
          s.open
            ? { open: false }
            : {
                open: true,
                ...(s.openTabs.length === 0 && { openTabs: ['flow'], tab: 'flow' }),
                ...(s.openTabs.length > 0 && !s.openTabs.includes(s.tab) && { tab: s.openTabs[0] }),
              },
        ),
    }),
    {
      name: 'lobechat-group-panel-v1',
      // People belong to one group, so their tabs are not kept.
      partialize: (s) => ({
        flowView: s.flowView,
        openTabs: s.openTabs.filter((tab) => !memberOfTab(tab)),
      }),
      storage: createJSONStorage(() => localStorage),
    },
  ),
);
