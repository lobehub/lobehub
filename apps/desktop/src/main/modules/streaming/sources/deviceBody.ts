import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

const CHROME_DIRECTORY = '/Library/Developer/DeviceKit/Chrome';
const CHROME_IDENTIFIER = /^com\.apple\.dt\.devicekit\.chrome\.([\w-]+)$/;

const chromeSchema = z.object({
  images: z.object({
    sizing: z.object({
      bottomHeight: z.number(),
      leftWidth: z.number(),
      rightWidth: z.number(),
      topHeight: z.number(),
    }),
  }),
  inputs: z.array(
    z.object({
      align: z.string(),
      anchor: z.string(),
      image: z.string(),
      name: z.string(),
      offsets: z.object({ normal: z.object({ x: z.number(), y: z.number() }) }),
    }),
  ),
  paths: z.object({ simpleOutsideBorder: z.object({ cornerRadiusX: z.number() }) }),
});
export type DeviceChrome = z.infer<typeof chromeSchema>;

const displaySchema = z.object({
  cornerRadiusUL: z.coerce.number().default(0),
  height: z.coerce.number().positive(),
  scale: z.coerce.number().positive(),
  width: z.coerce.number().positive(),
});
export type DeviceDisplay = z.infer<typeof displaySchema>;

interface Size {
  height: number;
  width: number;
}

const simctlSchema = z.object({
  devices: z.record(
    z.string(),
    z.array(z.object({ deviceTypeIdentifier: z.string().optional(), udid: z.string() })),
  ),
  devicetypes: z.array(
    z.object({ bundlePath: z.string(), identifier: z.string(), name: z.string() }),
  ),
});

export const findDeviceType = (simctl: unknown, udid: string) => {
  const { devices, devicetypes } = simctlSchema.parse(simctl);
  const device = Object.values(devices)
    .flat()
    .find((entry) => entry.udid === udid);
  return devicetypes.find((type) => type.identifier === device?.deviceTypeIdentifier);
};

export const pdfPageSize = (pdf: string): Size | undefined => {
  const box = /MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdf);
  return box ? { height: Number(box[2]), width: Number(box[1]) } : undefined;
};

export const layoutDeviceBody = (options: {
  chrome: DeviceChrome;
  display: DeviceDisplay;
  imageSizes: Record<string, Size | undefined>;
  model: string;
}): DeviceBody => {
  const { chrome, display, imageSizes, model } = options;
  const { bottomHeight, leftWidth, rightWidth, topHeight } = chrome.images.sizing;
  const screen = { height: display.height / display.scale, width: display.width / display.scale };
  const width = leftWidth + screen.width + rightWidth;
  const height = topHeight + screen.height + bottomHeight;

  const radius = chrome.paths.simpleOutsideBorder.cornerRadiusX;
  // A foldable reports the near-square corner at its hinge, which would reach past the body.
  const screenRadius = Math.max(display.cornerRadiusUL, radius - Math.max(leftWidth, topHeight), 0);

  const buttons: DeviceBody['buttons'] = [];
  let homeButton: DeviceBody['homeButton'];
  for (const input of chrome.inputs) {
    const size = imageSizes[input.image];
    if (!size) continue;
    const { x, y } = input.offsets.normal;
    if (input.anchor === 'left' || input.anchor === 'right') {
      buttons.push({ length: size.height, offset: y, side: input.anchor });
    } else if (input.anchor === 'top') {
      const offset = input.align === 'trailing' ? width + x - size.width : x;
      buttons.push({ length: size.width, offset, side: 'top' });
    } else if (input.name === 'home') {
      homeButton = { diameter: size.width, y: height + y + size.height / 2 };
    }
  }

  return {
    buttons,
    height,
    ...(homeButton && { homeButton }),
    model,
    radius,
    screen: { ...screen, radius: screenRadius, x: leftWidth, y: topHeight },
    width,
  };
};

const plistValue = async (file: string, key: string, format: 'json' | 'raw') => {
  const { stdout } = await execFileAsync('plutil', ['-extract', key, format, '-o', '-', file]);
  return stdout.trim();
};

export const readDeviceBody = async (udid: string): Promise<DeviceBody> => {
  const { stdout } = await execFileAsync('xcrun', ['simctl', 'list', '-j'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const type = findDeviceType(JSON.parse(stdout), udid);
  if (!type) throw new Error(`Simulator ${udid} has no known device type.`);

  const resources = path.join(type.bundlePath, 'Contents/Resources');
  const [identifier, displayJson] = await Promise.all([
    plistValue(path.join(resources, 'profile.plist'), 'chromeIdentifier', 'raw'),
    plistValue(path.join(resources, 'capabilities.plist'), 'capabilities.displays.0', 'json'),
  ]);
  const chromeName = CHROME_IDENTIFIER.exec(identifier)?.[1];
  if (!chromeName) throw new Error(`Unknown device chrome ${identifier}.`);

  const chromeResources = path.join(
    CHROME_DIRECTORY,
    `${chromeName}.devicechrome`,
    'Contents/Resources',
  );
  const chrome = chromeSchema.parse(
    JSON.parse(await readFile(path.join(chromeResources, 'chrome.json'), 'utf8')),
  );
  const images = [...new Set(chrome.inputs.map((input) => input.image))];
  const sizes = await Promise.all(
    images.map(async (image) => {
      const pdf = await readFile(path.join(chromeResources, `${image}.pdf`), 'latin1').catch(
        () => '',
      );
      return [image, pdfPageSize(pdf)] as const;
    }),
  );

  return layoutDeviceBody({
    chrome,
    display: displaySchema.parse(JSON.parse(displayJson)),
    imageSizes: Object.fromEntries(sizes),
    model: type.name,
  });
};
