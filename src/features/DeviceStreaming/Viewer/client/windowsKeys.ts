import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';

const META = new Set(['MetaLeft', 'MetaRight']);
/**
 * ⌘ becomes the right Ctrl, so the Mac's own Control key (left Ctrl) stays a key of its own on
 * Windows and letting go of one does not release the other.
 */
const COMMAND_CTRL = 'ControlRight';
const SWITCHER_ALT = 'AltLeft';
const WINDOWS_KEY = 'MetaLeft';

/**
 * Rewrites a Mac viewer's keys for a Windows publisher: ⌘ holds Ctrl, so ⌘C copies; ⌘Tab becomes
 * Alt+Tab, with Alt held until ⌘ is let go so repeated Tabs cycle; ⌘Space taps the Windows key, as
 * Spotlight opens Start search. Control, Option and Shift pass through as Ctrl, Alt and Shift. Caps
 * Lock on a Mac only says on (keydown) and off (keyup), while Windows toggles on each press, so each
 * of its events becomes a whole press.
 * Everything that is not a key is sent as it is.
 */
export const createWindowsKeys = (send: (input: ViewerInput) => void) => {
  const metaDown = new Set<string>();
  /** What ⌘ holds on Windows right now. */
  let holding: typeof COMMAND_CTRL | typeof SWITCHER_ALT | undefined;
  /** Keys whose keydown was used up by a shortcut, so their keyup goes nowhere either. */
  const swallowed = new Set<string>();

  const press = (code: string, phase: 'down' | 'up') => send({ code, phase, t: 'key' });
  const hold = (code: typeof COMMAND_CTRL | typeof SWITCHER_ALT | undefined) => {
    if (holding === code) return;
    if (holding) press(holding, 'up');
    holding = code;
    if (code) press(code, 'down');
  };

  const onKey = (input: Extract<ViewerInput, { t: 'key' }>) => {
    const { code, phase } = input;
    if (META.has(code)) {
      if (phase === 'down') {
        if (metaDown.size === 0) hold(COMMAND_CTRL);
        metaDown.add(code);
      } else if (metaDown.delete(code) && metaDown.size === 0) {
        hold(undefined);
      }
      return;
    }
    if (code === 'CapsLock') {
      press(code, 'down');
      press(code, 'up');
      return;
    }
    if (phase === 'up' && swallowed.delete(code)) return;
    // A held key repeats its keydown: a shortcut already used up by the first one stays used up.
    if (phase === 'down' && swallowed.has(code)) return;
    if (metaDown.size > 0 && phase === 'down') {
      if (code === 'Space') {
        hold(undefined);
        press(WINDOWS_KEY, 'down');
        press(WINDOWS_KEY, 'up');
        swallowed.add(code);
        return;
      }
      if (code === 'Tab') hold(SWITCHER_ALT);
      else if (!holding) hold(COMMAND_CTRL);
    }
    send(input);
  };

  return {
    send: (input: ViewerInput) => {
      if (input.t === 'key') onKey(input);
      else send(input);
    },
  };
};
