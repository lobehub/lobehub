import { create } from 'zustand';

export type GroupPanelTab = 'files' | 'flow' | 'outputs' | 'timeline';

export type GroupPanelView =
  | { type: 'settings' }
  /** A step as it is set up. */
  | { stepId: string; type: 'step' }
  | { type: 'tabs' };

interface GroupFlowPanelState {
  /** Step list or canvas in the flow tab. */
  flowView: 'canvas' | 'list';
  open: boolean;
  /** Result shown in full in the outputs tab; the latest one when unset. */
  outputId?: string;
  /** Row picked in the timeline, by the message that carries the result. */
  selectedMemberId?: string;
  tab: GroupPanelTab;
  view: GroupPanelView;
}

interface GroupFlowPanelActions {
  back: () => void;
  close: () => void;
  openMember: (messageId: string) => void;
  openOutput: (messageId?: string) => void;
  openSettings: () => void;
  openStep: (stepId: string) => void;
  openTab: (tab: GroupPanelTab) => void;
  setFlowView: (view: GroupFlowPanelState['flowView']) => void;
  toggle: () => void;
}

const initialState: GroupFlowPanelState = {
  flowView: 'list',
  open: false,
  tab: 'flow',
  view: { type: 'tabs' },
};

/** What the side panel of a group shows. The conversation stays where it is. */
export const useGroupPanelStore = create<GroupFlowPanelActions & GroupFlowPanelState>()((set) => ({
  ...initialState,
  back: () => set({ view: { type: 'tabs' } }),
  close: () => set({ open: false }),
  openMember: (messageId) =>
    set({
      open: true,
      selectedMemberId: messageId,
      tab: 'timeline',
      view: { type: 'tabs' },
    }),
  openOutput: (outputId) => set({ open: true, outputId, tab: 'outputs', view: { type: 'tabs' } }),
  openSettings: () => set({ open: true, view: { type: 'settings' } }),
  openStep: (stepId) => set({ open: true, tab: 'flow', view: { stepId, type: 'step' } }),
  openTab: (tab) => set({ open: true, tab, view: { type: 'tabs' } }),
  setFlowView: (flowView) => set({ flowView }),
  toggle: () => set((s) => ({ open: !s.open })),
}));
