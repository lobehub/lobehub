#!/usr/bin/env bun
import type { PhoneUseApiName } from '../../packages/device-control/src/iphoneMirror';
import { createLocalIphoneMirrorRuntime } from './auvExec';

const USAGE = `LobeHub iPhone Mirroring CLI (Phase 1A prototype)

Usage:
  bun scripts/iphoneMirror/cli.ts status
  bun scripts/iphoneMirror/cli.ts connect [--no-launch]
  bun scripts/iphoneMirror/cli.ts observe [--find <text>]
  bun scripts/iphoneMirror/cli.ts open-app <appName> [--method auto|paste|type]
  bun scripts/iphoneMirror/cli.ts tap <x> <y> [--double] [--capture]
  bun scripts/iphoneMirror/cli.ts tap --text <label> [--index 0] [--double] [--capture]
  bun scripts/iphoneMirror/cli.ts swipe <up|down|left|right> [--distance short|medium|long] [--mode auto|scroll|drag] [--capture]
  bun scripts/iphoneMirror/cli.ts type <text> [--submit] [--method auto|paste|type] [--capture]
  bun scripts/iphoneMirror/cli.ts shortcut <home|app_switcher|spotlight|enter|escape|backspace> [--capture]
`;

const getFlagValue = (args: string[], flag: string): string | undefined => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
};

const hasFlag = (args: string[], flag: string): boolean => args.includes(flag);

const main = async () => {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    process.exit(0);
  }

  const runtime = createLocalIphoneMirrorRuntime();
  let apiName: PhoneUseApiName;
  let payload: Record<string, unknown> = {};

  switch (command) {
    case 'status': {
      apiName = 'getStatus';
      break;
    }
    case 'connect': {
      apiName = 'connect';
      payload = { launchIfClosed: !hasFlag(rest, '--no-launch') };
      break;
    }
    case 'observe': {
      apiName = 'observe';
      const findText = getFlagValue(rest, '--find');
      if (findText) payload = { findText };
      break;
    }
    case 'open-app': {
      apiName = 'openApp';
      const appName = rest[0];
      if (!appName) throw new Error('Missing <appName>');
      const method = getFlagValue(rest, '--method');
      payload = { appName, ...(method && { method }) };
      break;
    }
    case 'tap': {
      apiName = 'tap';
      const text = getFlagValue(rest, '--text');
      const captureAfter = hasFlag(rest, '--capture');
      const doubleTap = hasFlag(rest, '--double');
      if (text) {
        const indexRaw = getFlagValue(rest, '--index');
        payload = {
          captureAfter,
          doubleTap,
          ...(indexRaw !== undefined && { index: Number(indexRaw) }),
          text,
        };
      } else {
        const x = Number(rest[0]);
        const y = Number(rest[1]);
        payload = { captureAfter, doubleTap, x, y };
      }
      break;
    }
    case 'swipe': {
      apiName = 'swipe';
      const direction = rest[0];
      const distance = getFlagValue(rest, '--distance');
      const mode = getFlagValue(rest, '--mode');
      payload = {
        captureAfter: hasFlag(rest, '--capture'),
        direction,
        ...(distance && { distance }),
        ...(mode && { mode }),
      };
      break;
    }
    case 'type': {
      apiName = 'typeText';
      const text = rest[0];
      if (!text) throw new Error('Missing <text>');
      const method = getFlagValue(rest, '--method');
      payload = {
        captureAfter: hasFlag(rest, '--capture'),
        ...(method && { method }),
        submit: hasFlag(rest, '--submit'),
        text,
      };
      break;
    }
    case 'shortcut': {
      apiName = 'pressShortcut';
      const shortcut = rest[0];
      payload = { captureAfter: hasFlag(rest, '--capture'), shortcut };
      break;
    }
    default: {
      throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
    }
  }

  const result = await runtime.dispatch(apiName, payload);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
