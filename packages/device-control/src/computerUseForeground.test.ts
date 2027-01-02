import { describe, expect, it } from 'vitest';

import { formatAuvContent, toAuvToolOutput } from './computerUse';
import {
  COMPUTER_IN_USE_EXIT_CODE,
  createComputerInUseResult,
  getAuvForegroundUse,
  getAuvTarget,
} from './computerUseForeground';

const use = (...argv: string[]) => getAuvForegroundUse(['invoke', ...argv, '--json']);
const APP = ['--target', 'com.tencent.xinWeChat'];

describe('getAuvForegroundUse', () => {
  it.each([
    ['help', ['--help']],
    ['the help of a command', ['input.typeText', '--help']],
    ['a dry run', ['input.typeText', 'hi', '--dry-run']],
    ['a window capture', ['window.capture', ...APP]],
    ['a window list', ['window.list']],
    ['the pointer position', ['input.getPointerPosition']],
    ['media control', ['media.pause']],
    ['a window click, which defaults to the background', ['window.clickText', '搜索', ...APP]],
    ['a window scroll, which defaults to the background', ['window.scroll', '1', '2', ...APP]],
    ['a click in a target window', ['input.clickPoint', '1', '2', '--target', 'window:12']],
    ['background typing', ['input.typeText', 'hi', ...APP, '--input-policy', 'background-only']],
    [
      'the --flag=value form',
      ['input.typeText', 'hi', '--target=a', '--input-policy=background-preferred'],
    ],
  ])('lets %s pass', (_, argv) => {
    expect(use(...argv)).toBe('none');
  });

  it.each(['install', 'open-accessibility-settings', 'status'])(
    'lets helper setup %s pass, as it opens System Settings for the person',
    (command) => {
      expect(getAuvForegroundUse(['setup', 'macos-helper', command])).toBe('none');
    },
  );

  it.each([['display.capture'], ['display.captureRegion'], ['display.findText']])(
    'treats %s as a look at the screen',
    (command) => {
      expect(use(command)).toBe('view');
    },
  );

  it.each([
    ['typing', ['input.typeText', 'hi', ...APP]],
    ['pasting', ['input.pasteText', 'hi', ...APP, '--input-policy', 'foreground-preferred']],
    [
      'a foreground click',
      ['window.clickText', 'OK', ...APP, '--input-policy=foreground-preferred'],
    ],
    ['activating an app', ['application.activate', ...APP]],
    ['focusing a window', ['window.focus', '--target', 'window:12']],
    ['restoring a window', ['window.setState', 'normal', '--target', 'window:12']],
    ['a command this version does not know', ['window.somethingNew', ...APP]],
  ])('sees that %s brings its target to the front', (_, argv) => {
    expect(use(...argv)).toBe('target');
  });

  it.each([
    ['typing without a target', ['input.typeText', 'hi']],
    ['a click on the screen', ['input.clickPoint', '1', '2']],
    ['a click on a display', ['input.clickPoint', '1', '2', '--target', 'display:1']],
    ['moving the pointer', ['input.moveMouse', '1', '2']],
    ['a click on text on the screen', ['display.clickText', 'OK']],
  ])('sees that %s acts on what is in front', (_, argv) => {
    expect(use(...argv)).toBe('current');
  });
});

describe('createComputerInUseResult', () => {
  it('is a failed call that tells the model to stop and tell the user', () => {
    const argv = ['invoke', 'input.typeText', 'hi'];
    const result = createComputerInUseResult({ argv });

    expect(result).toMatchObject({ argv, exitCode: COMPUTER_IN_USE_EXIT_CODE });
    expect(toAuvToolOutput(result).success).toBe(false);
    expect(formatAuvContent(result)).toContain('Do not retry');
  });
});

describe('getAuvTarget', () => {
  it.each([
    [['--target', 'com.tencent.xinWeChat'], { applicationId: 'com.tencent.xinWeChat' }],
    [['--target=app:com.tencent.xinWeChat'], { applicationId: 'com.tencent.xinWeChat' }],
    [['--target', 'window:19931'], { windowId: '19931' }],
    [['--target', 'display:1'], undefined],
    [[], undefined],
  ])('reads %j', (options, target) => {
    expect(getAuvTarget(['invoke', 'input.pasteText', 'hi', ...options])).toEqual(target);
  });
});
