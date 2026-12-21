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
  chromeIdentifier: z.string().optional(),
  cornerRadiusUL: z.coerce.number().default(0),
  cornerRadiusUR: z.coerce.number().optional(),
  displayType: z.string().optional(),
  height: z.coerce.number().positive(),
  scale: z.coerce.number().positive(),
  width: z.coerce.number().positive(),
});
export type DeviceDisplay = z.input<typeof displaySchema>;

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

// The inner display and its chrome are described standing up, but a foldable opens on its side.
const layoutFold = (
  outer: DeviceDisplay,
  inner: { chrome: DeviceChrome; display: DeviceDisplay },
): DeviceBody['fold'] => {
  const { bottomHeight, leftWidth, rightWidth, topHeight } = inner.chrome.images.sizing;
  const { cornerRadiusUL, height, scale, width } = displaySchema.parse(inner.display);
  const screen = { height: width / scale, width: height / scale };
  return {
    height: leftWidth + screen.height + rightWidth,
    hingeRadius: displaySchema.parse(outer).cornerRadiusUL,
    screen: { ...screen, radius: cornerRadiusUL, x: bottomHeight, y: leftWidth },
    width: bottomHeight + screen.width + topHeight,
  };
};

export const layoutDeviceBody = (options: {
  chrome: DeviceChrome;
  display: DeviceDisplay;
  imageSizes: Record<string, Size | undefined>;
  inner?: { chrome: DeviceChrome; display: DeviceDisplay };
  model: string;
}): DeviceBody => {
  const { chrome, imageSizes, inner, model } = options;
  const display = displaySchema.parse(options.display);
  const { bottomHeight, leftWidth, rightWidth, topHeight } = chrome.images.sizing;
  const screen = { height: display.height / display.scale, width: display.width / display.scale };
  const width = leftWidth + screen.width + rightWidth;
  const height = topHeight + screen.height + bottomHeight;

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
    ...(inner && { fold: layoutFold(options.display, inner) }),
    height,
    ...(homeButton && { homeButton }),
    model,
    radius: chrome.paths.simpleOutsideBorder.cornerRadiusX,
    screen: {
      ...screen,
      radius: display.cornerRadiusUR ?? display.cornerRadiusUL,
      x: leftWidth,
      y: topHeight,
    },
    width,
  };
};

const plistValue = async (file: string, key: string, format: 'json' | 'raw') => {
  const { stdout } = await execFileAsync('plutil', ['-extract', key, format, '-o', '-', file]);
  return stdout.trim();
};

const readChrome = async (identifier: string) => {
  const name = CHROME_IDENTIFIER.exec(identifier)?.[1];
  if (!name) throw new Error(`Unknown device chrome ${identifier}.`);
  const directory = path.join(CHROME_DIRECTORY, `${name}.devicechrome`, 'Contents/Resources');
  const json = await readFile(path.join(directory, 'chrome.json'), 'utf8');
  return { chrome: chromeSchema.parse(JSON.parse(json)), directory };
};

const readImageSizes = async (chrome: DeviceChrome, directory: string) => {
  const images = [...new Set(chrome.inputs.map((input) => input.image))];
  const sizes = await Promise.all(
    images.map(async (image) => {
      const pdf = await readFile(path.join(directory, `${image}.pdf`), 'latin1').catch(() => '');
      return [image, pdfPageSize(pdf)] as const;
    }),
  );
  return Object.fromEntries(sizes);
};

export const readDeviceBody = async (udid: string): Promise<DeviceBody> => {
  const { stdout } = await execFileAsync('xcrun', ['simctl', 'list', '-j'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const type = findDeviceType(JSON.parse(stdout), udid);
  if (!type) throw new Error(`Simulator ${udid} has no known device type.`);

  const resources = path.join(type.bundlePath, 'Contents/Resources');
  const [identifier, displaysJson] = await Promise.all([
    plistValue(path.join(resources, 'profile.plist'), 'chromeIdentifier', 'raw'),
    plistValue(path.join(resources, 'capabilities.plist'), 'capabilities.displays', 'json'),
  ]);
  const displays = z.array(z.unknown()).parse(JSON.parse(displaysJson));
  const display = displaySchema.parse(displays[0]);
  const innerDisplay = displays
    .slice(1)
    .map((entry) => displaySchema.safeParse(entry).data)
    .find((entry) => entry?.displayType === 'integrated' && entry.chromeIdentifier);

  const { chrome, directory } = await readChrome(identifier);
  const inner = innerDisplay?.chromeIdentifier && {
    chrome: (await readChrome(innerDisplay.chromeIdentifier)).chrome,
    display: innerDisplay,
  };
  return layoutDeviceBody({
    chrome,
    display,
    imageSizes: await readImageSizes(chrome, directory),
    ...(inner && { inner }),
    model: type.name,
  });
};
