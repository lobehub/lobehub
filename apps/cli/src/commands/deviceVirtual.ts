import fs from 'node:fs/promises';

import type { Command } from 'commander';

import { RcDeviceClient } from '../device/rcDeviceClient';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

interface RcDeviceEndpointOptions {
  endpoint?: string;
  json?: boolean;
  token?: string;
}

const buildClient = (opts: RcDeviceEndpointOptions): RcDeviceClient => {
  const baseUrl = opts.endpoint?.trim() || process.env.RC_DEVICE_ENDPOINT?.trim() || '';
  if (!baseUrl) {
    log.error(
      'Missing device endpoint. Pass --endpoint <url> or set RC_DEVICE_ENDPOINT (for example http://127.0.0.1:44773 or the rc-data-plane-gateway /namespaces/<ns>/devices/<name>/control URL).',
    );
    process.exit(1);
  }
  const token = opts.token?.trim() || process.env.RC_DEVICE_TOKEN?.trim() || undefined;
  return new RcDeviceClient({ baseUrl, token });
};

const withCommonOptions = (cmd: Command): Command =>
  cmd
    .option('--endpoint <url>', 'rc device control HTTP endpoint (or RC_DEVICE_ENDPOINT)')
    .option('--token <token>', 'Bearer token for the device control API (or RC_DEVICE_TOKEN)')
    .option('--json', 'Output JSON');

export function registerDeviceVirtualCommand(device: Command) {
  const sim = device
    .command('sim')
    .alias('virtual')
    .description('Interact directly with an rc-managed virtual/simulator Device');

  withCommonOptions(
    sim.command('info').description('Show live device metadata and UI form-factor details'),
  ).action(async (opts: RcDeviceEndpointOptions) => {
    const info = await buildClient(opts).fetchInfo();
    if (opts.json) {
      outputJson(info);
      return;
    }
    console.log(
      `${info.name} (${info.platform}/${info.driver}) model=${info.model} state=${info.state}`,
    );
    if (info.screenWidth && info.screenHeight) {
      console.log(
        `Screen: ${info.screenWidth}x${info.screenHeight}${info.foldable ? ' (foldable)' : ''}`,
      );
    }
    if (info.buttons?.length) {
      console.log(`Buttons: ${info.buttons.join(', ')}`);
    }
  });

  withCommonOptions(
    sim
      .command('install <appPathOrUrl>')
      .description('Install an app bundle (.app/.ipa/.apk or URL) onto the Device')
      .option('--bundle-id <id>', 'Bundle/package ID for optional immediate launch')
      .option('--launch', 'Launch the app right after installation'),
  ).action(
    async (
      appPathOrUrl: string,
      opts: RcDeviceEndpointOptions & { bundleId?: string; launch?: boolean },
    ) => {
      const res = await buildClient(opts).installApp(appPathOrUrl, {
        bundleId: opts.bundleId,
        launch: opts.launch,
      });
      if (opts.json) {
        outputJson(res);
        return;
      }
      console.log(
        `Installed ${appPathOrUrl} (bundleID=${res.bundleID ?? '-'}, launched=${Boolean(res.launched)})`,
      );
    },
  );

  withCommonOptions(
    sim.command('launch <bundleId>').description('Launch an installed application by bundle ID'),
  ).action(async (bundleId: string, opts: RcDeviceEndpointOptions) => {
    await buildClient(opts).launchApp(bundleId);
    console.log(`Launched ${bundleId}`);
  });

  withCommonOptions(
    sim
      .command('tap')
      .description('Tap an accessibility target or pixel coordinates')
      .option('--target <axTarget>', 'Accessibility target (for example @e3 or button:Save)')
      .option('--x <px>', 'X coordinate', Number)
      .option('--y <px>', 'Y coordinate', Number),
  ).action(async (opts: RcDeviceEndpointOptions & { target?: string; x?: number; y?: number }) => {
    await buildClient(opts).tap({ target: opts.target, x: opts.x, y: opts.y });
  });

  withCommonOptions(
    sim
      .command('swipe')
      .description('Swipe directionally or between coordinates')
      .option('--direction <dir>', 'up | down | left | right | home | back')
      .option('--from-x <px>', 'Start X', Number)
      .option('--from-y <px>', 'Start Y', Number)
      .option('--to-x <px>', 'End X', Number)
      .option('--to-y <px>', 'End Y', Number),
  ).action(
    async (
      opts: RcDeviceEndpointOptions & {
        direction?: string;
        fromX?: number;
        fromY?: number;
        toX?: number;
        toY?: number;
      },
    ) => {
      await buildClient(opts).swipe({
        direction: opts.direction,
        fromX: opts.fromX,
        fromY: opts.fromY,
        toX: opts.toX,
        toY: opts.toY,
      });
    },
  );

  withCommonOptions(
    sim
      .command('type <text>')
      .description('Type text into the focused input')
      .option('--target <axTarget>', 'Optional accessibility target'),
  ).action(async (text: string, opts: RcDeviceEndpointOptions & { target?: string }) => {
    await buildClient(opts).typeText(text, opts.target);
  });

  withCommonOptions(
    sim
      .command('button <name>')
      .description(
        'Press a hardware/edge button (side, lock, home, volup, voldown, action, siri, ...)',
      )
      .option('--ms <durationMs>', 'Optional hold duration in milliseconds', Number),
  ).action(async (name: string, opts: RcDeviceEndpointOptions & { ms?: number }) => {
    await buildClient(opts).pressButton(name, opts.ms);
  });

  withCommonOptions(
    sim
      .command('fold')
      .description('Control foldable hinge angle or posture')
      .option('--angle <deg>', 'Hinge angle 0-180', Number)
      .option('--posture <posture>', 'folded | half | unfolded'),
  ).action(async (opts: RcDeviceEndpointOptions & { angle?: number; posture?: string }) => {
    await buildClient(opts).setFold({ angle: opts.angle, posture: opts.posture });
  });

  withCommonOptions(
    sim
      .command('screenshot')
      .description('Capture a PNG screenshot from the Device')
      .requiredOption('--out <path>', 'Destination PNG file path'),
  ).action(async (opts: RcDeviceEndpointOptions & { out: string }) => {
    const png = await buildClient(opts).captureScreenshot();
    await fs.writeFile(opts.out, png);
    console.log(`Saved screenshot (${png.byteLength} bytes) to ${opts.out}`);
  });

  withCommonOptions(
    sim.command('snapshot').description('Capture the accessibility tree JSON snapshot'),
  ).action(async (opts: RcDeviceEndpointOptions) => {
    const raw = await buildClient(opts).captureSnapshot();
    process.stdout.write(raw.endsWith('\n') ? raw : `${raw}\n`);
  });

  withCommonOptions(
    sim.command('stream').description('Show live display streaming and MCP session URLs'),
  ).action(async (opts: RcDeviceEndpointOptions) => {
    const session = await buildClient(opts).fetchStreamSession();
    if (opts.json) {
      outputJson(session);
      return;
    }
    console.log(`Transport: ${session.transport} (port ${session.port})`);
    if (session.controlURL) console.log(`Control:   ${session.controlURL}`);
    if (session.viewURL) console.log(`View:      ${session.viewURL}`);
    if (session.webrtcURL) console.log(`WebRTC:    ${session.webrtcURL}`);
    if (session.mcpURL) console.log(`MCP:       ${session.mcpURL}`);
  });
}
