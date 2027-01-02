import { DEFAULT_MODIFIER_MODE, type ModifierMode } from './keyMapping';

const KEY = 'lobehub:streaming:modifier-mode';

export interface ModifierModePreference {
  read: () => ModifierMode;
  write: (mode: ModifierMode) => void;
}

/**
 * What ⌘ sends to a PC (or Ctrl to a Mac), kept for every computer this viewer streams: it follows
 * the person's habits, not the computer. Only a change from the default is stored.
 */
export const modifierModePreference = (): ModifierModePreference => ({
  read: () => {
    try {
      return localStorage.getItem(KEY) === 'keep' ? 'keep' : DEFAULT_MODIFIER_MODE;
    } catch {
      return DEFAULT_MODIFIER_MODE;
    }
  },
  write: (mode) => {
    try {
      if (mode === DEFAULT_MODIFIER_MODE) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, mode);
    } catch {
      // Without storage the choice lasts as long as the window.
    }
  },
});
