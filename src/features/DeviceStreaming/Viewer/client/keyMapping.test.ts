import { describe, expect, it } from 'vitest';

import {
  createKeyMapper,
  type KeyRoute,
  keyRoute,
  type LocalKey,
  modifierChoices,
  type ModifierMode,
  publisherKeyboard,
  viewerKeyboard,
} from './keyMapping';

const key = (code: string, phase: 'down' | 'up' = 'down', capsLock?: boolean): LocalKey => ({
  capsLock,
  code,
  phase,
});

const run = (route: KeyRoute, mode: ModifierMode, ...keys: LocalKey[]) => {
  const mapper = createKeyMapper(route, mode);
  return keys.flatMap((local) => mapper.map(local)).map(({ code, phase }) => `${code}:${phase}`);
};

describe('keyRoute', () => {
  it('maps nothing between two computers of the same kind', () => {
    expect(keyRoute('mac', 'mac')).toBe('same');
    expect(keyRoute('windows', 'windows')).toBe('same');
    expect(keyRoute('linux', 'windows')).toBe('same');
  });

  it('crosses between a Mac and a PC either way', () => {
    expect(keyRoute('mac', 'windows')).toBe('macToPc');
    expect(keyRoute('windows', 'mac')).toBe('pcToMac');
    expect(keyRoute('linux', 'mac')).toBe('pcToMac');
  });

  it("reads the publisher's platform, a publisher without one being a Mac", () => {
    expect(publisherKeyboard('win32')).toBe('windows');
    expect(publisherKeyboard('darwin')).toBe('mac');
    expect(publisherKeyboard(undefined)).toBe('mac');
    expect(publisherKeyboard('linux')).toBe('linux');
  });

  it("reads the viewer's operating system", () => {
    expect(viewerKeyboard('Mac OS')).toBe('mac');
    expect(viewerKeyboard('Windows')).toBe('windows');
    expect(viewerKeyboard('Ubuntu')).toBe('linux');
  });
});

describe('modifierChoices', () => {
  it('offers what ⌘ sends to a PC, and what Ctrl sends to a Mac', () => {
    expect(modifierChoices('macToPc')).toEqual({
      choices: [
        { label: 'streaming.keyboard.commandAsCtrl', mode: 'translate' },
        { label: 'streaming.keyboard.commandAsWindows', mode: 'keep' },
      ],
      heading: 'streaming.keyboard.commandSends',
    });
    expect(modifierChoices('pcToMac')?.heading).toBe('streaming.keyboard.ctrlSends');
    expect(modifierChoices('same')).toBeUndefined();
  });
});

describe('createKeyMapper between computers of the same kind', () => {
  it('sends every key as it is, Caps Lock included', () => {
    expect(
      run('same', 'translate', key('MetaLeft'), key('KeyC'), key('CapsLock', 'down', true)),
    ).toEqual(['MetaLeft:down', 'KeyC:down', 'CapsLock:down']);
  });
});

describe('createKeyMapper from a Mac to a PC, ⌘ as Ctrl', () => {
  const mac = (...keys: LocalKey[]) => run('macToPc', 'translate', ...keys);

  it('holds Ctrl for ⌘, so ⌘C copies', () => {
    expect(mac(key('MetaLeft'), key('KeyC'), key('KeyC', 'up'), key('MetaLeft', 'up'))).toEqual([
      'ControlRight:down',
      'KeyC:down',
      'KeyC:up',
      'ControlRight:up',
    ]);
  });

  it('passes Control, Option and Shift through as Ctrl, Alt and Shift', () => {
    expect(mac(key('ControlLeft'), key('AltLeft'), key('ShiftLeft'), key('KeyA'))).toEqual([
      'ControlLeft:down',
      'AltLeft:down',
      'ShiftLeft:down',
      'KeyA:down',
    ]);
  });

  it('turns ⌘Tab into Alt+Tab and keeps Alt down until ⌘ is let go, so repeated Tabs cycle', () => {
    expect(
      mac(
        key('MetaLeft'),
        key('Tab'),
        key('Tab', 'up'),
        key('Tab'),
        key('Tab', 'up'),
        key('MetaLeft', 'up'),
      ),
    ).toEqual([
      'ControlRight:down',
      'ControlRight:up',
      'AltLeft:down',
      'Tab:down',
      'Tab:up',
      'Tab:down',
      'Tab:up',
      'AltLeft:up',
    ]);
  });

  it('turns ⌘Space into one tap of the Windows key, however long Space repeats', () => {
    expect(
      mac(key('MetaLeft'), key('Space'), key('Space'), key('Space', 'up'), key('MetaLeft', 'up')),
    ).toEqual(['ControlRight:down', 'ControlRight:up', 'MetaLeft:down', 'MetaLeft:up']);
  });

  it('holds Ctrl again for a shortcut typed after ⌘Space while ⌘ is still down', () => {
    expect(
      mac(key('MetaLeft'), key('Space'), key('Space', 'up'), key('KeyV'), key('MetaLeft', 'up')),
    ).toEqual([
      'ControlRight:down',
      'ControlRight:up',
      'MetaLeft:down',
      'MetaLeft:up',
      'ControlRight:down',
      'KeyV:down',
      'ControlRight:up',
    ]);
  });

  it('releases Ctrl only when the last ⌘ key is let go', () => {
    expect(
      mac(key('MetaLeft'), key('MetaRight'), key('MetaLeft', 'up'), key('MetaRight', 'up')),
    ).toEqual(['ControlRight:down', 'ControlRight:up']);
  });

  it('lets go of the Ctrl it holds when the mapping is swapped out', () => {
    const mapper = createKeyMapper('macToPc', 'translate');
    mapper.map(key('MetaLeft'));
    expect(mapper.release()).toEqual([{ code: 'ControlRight', phase: 'up', t: 'key' }]);
    expect(mapper.release()).toEqual([]);
  });
});

describe('createKeyMapper from a Mac to a PC, ⌘ as the Windows key', () => {
  const mac = (...keys: LocalKey[]) => run('macToPc', 'keep', ...keys);

  it('sends ⌘ as the Windows key, so ⌘Tab and ⌘Space are those of Windows', () => {
    expect(
      mac(key('MetaLeft'), key('Tab'), key('Tab', 'up'), key('Space'), key('MetaLeft', 'up')),
    ).toEqual(['MetaLeft:down', 'Tab:down', 'Tab:up', 'Space:down', 'MetaLeft:up']);
  });
});

describe('createKeyMapper from a Mac to a PC: Caps Lock', () => {
  it("presses Caps Lock on the PC each time the Mac's lock changes", () => {
    // A Mac says on (keydown) and off (keyup); Windows toggles on every whole press.
    for (const mode of ['translate', 'keep'] as const) {
      expect(
        run('macToPc', mode, key('CapsLock', 'down', true), key('CapsLock', 'up', false)),
      ).toEqual(['CapsLock:down', 'CapsLock:up', 'CapsLock:down', 'CapsLock:up']);
    }
  });

  it("follows the Mac's lock on any key, as one turned on while the viewer was away", () => {
    expect(run('macToPc', 'translate', key('KeyA', 'down', true), key('KeyA', 'up', true))).toEqual(
      ['CapsLock:down', 'CapsLock:up', 'KeyA:down', 'KeyA:up'],
    );
  });

  it('changes nothing for a Caps Lock that does not say the state, as a release on blur', () => {
    expect(
      run('macToPc', 'translate', key('CapsLock', 'down', true), key('CapsLock', 'up')),
    ).toEqual(['CapsLock:down', 'CapsLock:up']);
  });
});

describe('createKeyMapper from a PC to a Mac', () => {
  it('swaps Ctrl and the Windows key, so Ctrl+C is ⌘C', () => {
    expect(
      run(
        'pcToMac',
        'translate',
        key('ControlLeft'),
        key('KeyC'),
        key('ControlLeft', 'up'),
        key('MetaLeft'),
        key('ControlRight'),
      ),
    ).toEqual(['MetaLeft:down', 'KeyC:down', 'MetaLeft:up', 'ControlLeft:down', 'MetaRight:down']);
  });

  it('keeps Ctrl as Control when asked to', () => {
    expect(run('pcToMac', 'keep', key('ControlLeft'), key('MetaLeft'))).toEqual([
      'ControlLeft:down',
      'MetaLeft:down',
    ]);
  });
});
