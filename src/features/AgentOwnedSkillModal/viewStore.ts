import { createStore, type StoreApi } from 'zustand/vanilla';

/** What the detail modal body shows: `SKILL.md` with its files, or the version history. */
export type AgentOwnedSkillDetailView = 'content' | 'versions';

export interface AgentOwnedSkillDetailViewState {
  view: AgentOwnedSkillDetailView;
}

export type AgentOwnedSkillDetailViewStore = StoreApi<AgentOwnedSkillDetailViewState>;

/**
 * One per open modal: the header's history button and the body read the same
 * view, and closing the modal drops it so the next one opens on the content.
 */
export const createDetailViewStore = (): AgentOwnedSkillDetailViewStore =>
  createStore<AgentOwnedSkillDetailViewState>(() => ({ view: 'content' }));
