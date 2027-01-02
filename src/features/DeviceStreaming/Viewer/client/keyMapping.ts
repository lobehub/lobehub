import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';

type KeyInput = Extract<ViewerInput, { t: 'key' }>;
type Phase = KeyInput['phase'];

/** The kind of keyboard a computer expects: a Mac's ⌘, or a PC's Ctrl and Windows key. */
export type KeyboardKind = 'linux' | 'mac' | 'windows';

/**
 * Which way keys cross: unchanged between two computers of the same kind, else from a Mac to a PC
 * or from a PC to a Mac. Linux types as Windows does (Ctrl shortcuts, a Super key).
 */
export type KeyRoute = 'macToPc' | 'pcToMac' | 'same';

/**
 * What the shortcut key becomes on the other kind of computer. `translate`: the key each one copies
 * with (⌘ on a Mac, Ctrl on a PC) stands for the other's, so ⌘C copies on a PC and Ctrl+C on a Mac.
 * `keep`: each key stays the key in its place, ⌘ the Windows key and Ctrl the Mac's Control.
 */
export type ModifierMode = 'keep' | 'translate';

export const DEFAULT_MODIFIER_MODE: ModifierMode = 'translate';

/** A key as the viewer's keyboard gave it, with the Caps Lock state when the event says it. */
export interface LocalKey {
  capsLock?: boolean;
  code: string;
  phase: Phase;
}

export interface KeyMapper {
  /** The keys to send for one local key, in order; may be none. */
  map: (key: LocalKey) => KeyInput[];
  /** Lets go of whatever the mapping itself holds down there, before it is replaced. */
  release: () => KeyInput[];
}

/** The publisher's `process.platform`; one that predates the field is a Mac. */
export const publisherKeyboard = (platform: string | undefined): KeyboardKind => {
  switch (platform) {
    case undefined:
    case 'darwin': {
      return 'mac';
    }
    case 'win32': {
      return 'windows';
    }
    default: {
      return 'linux';
    }
  }
};

/** The viewer's operating system as `getPlatform()` names it (ua-parser). */
export const viewerKeyboard = (osName: string | undefined): KeyboardKind => {
  if (osName === 'Mac OS') return 'mac';
  if (osName === 'Windows') return 'windows';
  return 'linux';
};

export const keyRoute = (local: KeyboardKind, remote: KeyboardKind): KeyRoute => {
  if ((local === 'mac') === (remote === 'mac')) return 'same';
  return local === 'mac' ? 'macToPc' : 'pcToMac';
};

type KeyboardLabel =
  | 'streaming.keyboard.commandAsCtrl'
  | 'streaming.keyboard.commandAsWindows'
  | 'streaming.keyboard.commandSends'
  | 'streaming.keyboard.ctrlAsCommand'
  | 'streaming.keyboard.ctrlAsCtrl'
  | 'streaming.keyboard.ctrlSends';

/** The keyboard menu for a route, as locale keys; none where nothing is mapped. */
export const modifierChoices = (
  route: KeyRoute,
):
  | { choices: { label: KeyboardLabel; mode: ModifierMode }[]; heading: KeyboardLabel }
  | undefined => {
  switch (route) {
    case 'macToPc': {
      return {
        choices: [
          { label: 'streaming.keyboard.commandAsCtrl', mode: 'translate' },
          { label: 'streaming.keyboard.commandAsWindows', mode: 'keep' },
        ],
        heading: 'streaming.keyboard.commandSends',
      };
    }
    case 'pcToMac': {
      return {
        choices: [
          { label: 'streaming.keyboard.ctrlAsCommand', mode: 'translate' },
          { label: 'streaming.keyboard.ctrlAsCtrl', mode: 'keep' },
        ],
        heading: 'streaming.keyboard.ctrlSends',
      };
    }
    case 'same': {
      return undefined;
    }
  }
};

const press = (code: string, phase: Phase): KeyInput => ({ code, phase, t: 'key' });

const identity = (): KeyMapper => ({
  map: ({ code, phase }) => [press(code, phase)],
  release: () => [],
});

/** A PC's Ctrl and Windows key change places, so Ctrl+C is ⌘C and the Windows key is Control. */
const PC_TO_MAC_SWAP: Record<string, string> = {
  ControlLeft: 'MetaLeft',
  ControlRight: 'MetaRight',
  MetaLeft: 'ControlLeft',
  MetaRight: 'ControlRight',
};

const pcToMac = (): KeyMapper => ({
  map: ({ code, phase }) => [press(PC_TO_MAC_SWAP[code] ?? code, phase)],
  release: () => [],
});

const META = new Set(['MetaLeft', 'MetaRight']);
/**
 * ⌘ becomes the right Ctrl, so the Mac's own Control key (left Ctrl) stays a key of its own on
 * Windows and letting go of one does not release the other.
 */
const COMMAND_CTRL = 'ControlRight';
const SWITCHER_ALT = 'AltLeft';
const WINDOWS_KEY = 'MetaLeft';

/**
 * A Mac to a PC. Control, Option and Shift pass through as Ctrl, Alt and Shift. With `translate`,
 * ⌘ holds Ctrl, so ⌘C copies; ⌘Tab becomes Alt+Tab, with Alt held until ⌘ is let go so repeated
 * Tabs cycle; ⌘Space taps the Windows key, as Spotlight opens Start search. With `keep`, ⌘ is the
 * Windows key. Either way the PC's Caps Lock follows the Mac's: a Mac only says on (keydown) and off
 * (keyup), while Windows toggles on each press, so the lock is pressed there whenever the state a
 * key event carries differs from what the PC was last given.
 */
const macToPc = (mode: ModifierMode): KeyMapper => {
  const metaDown = new Set<string>();
  /** What ⌘ holds on Windows right now. */
  let holding: typeof COMMAND_CTRL | typeof SWITCHER_ALT | undefined;
  /** Keys whose keydown was used up by a shortcut, so their keyup goes nowhere either. */
  const swallowed = new Set<string>();
  /** The PC's Caps Lock as this viewer last set it; assumed off until the Mac says otherwise. */
  let pcCapsLock = false;

  const hold = (out: KeyInput[], code: typeof COMMAND_CTRL | typeof SWITCHER_ALT | undefined) => {
    if (holding === code) return;
    if (holding) out.push(press(holding, 'up'));
    holding = code;
    if (code) out.push(press(code, 'down'));
  };

  const translated = (out: KeyInput[], { code, phase }: LocalKey) => {
    if (META.has(code)) {
      if (phase === 'down') {
        if (metaDown.size === 0) hold(out, COMMAND_CTRL);
        metaDown.add(code);
      } else if (metaDown.delete(code) && metaDown.size === 0) {
        hold(out, undefined);
      }
      return;
    }
    if (phase === 'up' && swallowed.delete(code)) return;
    // A held key repeats its keydown: a shortcut already used up by the first one stays used up.
    if (phase === 'down' && swallowed.has(code)) return;
    if (metaDown.size > 0 && phase === 'down') {
      if (code === 'Space') {
        hold(out, undefined);
        out.push(press(WINDOWS_KEY, 'down'), press(WINDOWS_KEY, 'up'));
        swallowed.add(code);
        return;
      }
      if (code === 'Tab') hold(out, SWITCHER_ALT);
      else if (!holding) hold(out, COMMAND_CTRL);
    }
    out.push(press(code, phase));
  };

  return {
    map: (key) => {
      const out: KeyInput[] = [];
      if (key.capsLock !== undefined && key.capsLock !== pcCapsLock) {
        pcCapsLock = key.capsLock;
        out.push(press('CapsLock', 'down'), press('CapsLock', 'up'));
      }
      // The lock follows the state above; its own events, and a release without a state, add nothing.
      if (key.code === 'CapsLock') return out;
      if (mode === 'translate') translated(out, key);
      else out.push(press(key.code, key.phase));
      return out;
    },
    release: () => {
      const out: KeyInput[] = [];
      hold(out, undefined);
      metaDown.clear();
      swallowed.clear();
      return out;
    },
  };
};

/** The one place that decides what a key becomes on the other computer. */
export const createKeyMapper = (route: KeyRoute, mode: ModifierMode): KeyMapper => {
  switch (route) {
    case 'macToPc': {
      return macToPc(mode);
    }
    case 'pcToMac': {
      return mode === 'translate' ? pcToMac() : identity();
    }
    case 'same': {
      return identity();
    }
  }
};
