import { getAuvForegroundUse, normalizeAuvArgv } from '@lobechat/device-control/computer-use';
import { describe, expect, it } from 'vitest';

import { systemPrompt } from './systemRole';

/**
 * The arguments each command the prompt shows accepts, as
 * `auv invoke <command> --help` of AUV 0.0.46 prints them. `positional` is how
 * many bare arguments it takes (`Infinity` for a list of keys).
 */
const AUV_0_0_46: Record<string, { options: string[]; positional: number; targets: string[] }> = {
  'application.activate': { options: [], positional: 0, targets: ['app'] },
  'display.list': { options: [], positional: 0, targets: [] },
  'input.clickPoint': {
    options: ['--button', '--relative-to', '--input-policy', '--click-count', '--title'],
    positional: 2,
    targets: ['app', 'window', 'display'],
  },
  'input.pressKeys': {
    options: ['--input-policy', '--count', '--interval-ms'],
    positional: Infinity,
    targets: ['app', 'window'],
  },
  'input.typeText': { options: ['--input-policy'], positional: 1, targets: ['app', 'window'] },
  'permission.probe': { options: [], positional: 0, targets: [] },
  'window.capture': { options: ['--title'], positional: 0, targets: ['app'] },
  'window.findText': { options: ['--title'], positional: 1, targets: ['app'] },
  'window.list': {
    options: ['--exclude-minimized', '--exclude-other-desktops'],
    positional: 0,
    targets: [],
  },
  'window.scroll': {
    options: ['--dx', '--dy', '--input-policy', '--title'],
    positional: 2,
    targets: ['app', 'window'],
  },
  'window.waitForText': {
    options: ['--title', '--timeout-ms', '--interval-ms'],
    positional: 1,
    targets: ['app'],
  },
};

const POINTER_COMMANDS = new Set(['input.clickPoint', 'input.dragMouse', 'window.scroll']);
const KEYBOARD_COMMANDS = new Set(['input.pressKeys', 'input.typeText']);

/** Every concrete command line the prompt shows, placeholders filled in. */
const examples = [...systemPrompt.matchAll(/\["invoke", [^\]]*\]/g)]
  .map(([json]) => JSON.parse(json.replaceAll('<id>', '12345')) as string[])
  .filter(([, command]) => command !== '--help' && command !== '<command>');

const optionValue = (argv: string[], name: string) => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};

describe('systemPrompt command examples', () => {
  it('shows each high-frequency command', () => {
    const shown = new Set(examples.map(([, command]) => command));

    for (const command of [
      'display.list',
      'window.list',
      'window.capture',
      'window.findText',
      'window.waitForText',
      'input.clickPoint',
      'input.typeText',
      'input.pressKeys',
      'application.activate',
    ])
      expect(shown).toContain(command);
  });

  it.each(examples.map((argv) => [argv.slice(1).join(' '), argv]))(
    'parses with AUV 0.0.46: %s',
    (_, argv) => {
      const [, command, ...rest] = argv;
      const spec = AUV_0_0_46[command];
      expect(spec, `${command} is not an AUV 0.0.46 command`).toBeDefined();

      const positional: string[] = [];
      for (let index = 0; index < rest.length; index++) {
        const argument = rest[index];
        if (!argument.startsWith('--')) {
          positional.push(argument);
          continue;
        }
        if (argument === '--target') {
          const kind = rest[++index].split(':')[0];
          expect(spec.targets, `${command} --target ${kind}:`).toContain(kind);
          continue;
        }
        expect(spec.options, `${command} ${argument}`).toContain(argument);
        // Every option shown takes a value, except these flags.
        if (argument !== '--exclude-minimized' && argument !== '--exclude-other-desktops') index++;
      }

      if (spec.positional === Infinity) expect(positional.length).toBeGreaterThan(0);
      else expect(positional).toHaveLength(spec.positional);
    },
  );
});

describe('systemPrompt background guidance', () => {
  it('names a window or app for every pointer example, so it runs in the background', () => {
    const pointer = examples.filter(([, command]) => POINTER_COMMANDS.has(command));
    expect(pointer.length).toBeGreaterThan(0);

    for (const argv of pointer) {
      expect(optionValue(argv, '--target')).toMatch(/^(?:app|window):/);
      // The desktop focus guard lets it run without waiting for the person.
      expect(getAuvForegroundUse([...argv, '--json'])).toBe('none');
    }
  });

  it('gives keyboard examples a target and never a background policy without one', () => {
    for (const argv of examples.filter(([, command]) => KEYBOARD_COMMANDS.has(command))) {
      expect(optionValue(argv, '--target')).toMatch(/^(?:app|window):/);
      expect(getAuvForegroundUse([...argv, '--json'])).toBe('target');
    }
  });

  it('recommends background-preferred, and warns against background-only', () => {
    expect(systemPrompt).toContain('--input-policy background-preferred');
    expect(systemPrompt).toContain('Do not use background-only');
  });

  it('explains what the focus guard does with a command without a target', () => {
    expect(systemPrompt).toContain('it is not clear which window this command means');
  });

  it('does not use command names from older AUV releases', () => {
    for (const stale of ['app.probePermissions', 'app.activate"', '"input.pressKey"'])
      expect(systemPrompt).not.toContain(stale);
  });
});

describe('systemPrompt macOS helper guidance', () => {
  const setup = [...systemPrompt.matchAll(/\["setup", [^\]]*\]/g)].map(
    ([json]) => JSON.parse(json) as string[],
  );

  it('shows only setup commands the desktop accepts', () => {
    expect(setup.length).toBeGreaterThan(0);
    for (const argv of setup)
      expect(() => normalizeAuvArgv({ argv }, { macosHelperSetup: true })).not.toThrow();
  });

  it('keeps setup to macOS and does not promise locking the session', () => {
    expect(systemPrompt).toContain('macOS helper (macOS only)');
    expect(systemPrompt).toContain('Do not run setup commands on Windows or Linux.');
    expect(systemPrompt).toContain('do not promise them');
    expect(systemPrompt).toContain('Never ask the user for a helper app path');
  });
});
