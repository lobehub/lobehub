import { describe, expect, it } from 'vitest';

import { type DeviceChrome, findDeviceType, layoutDeviceBody, pdfPageSize } from '../deviceBody';

const chrome = (
  inputs: DeviceChrome['inputs'],
  border: number | { bottom: number; side: number; top: number } = 18,
): DeviceChrome => {
  const { bottom, side, top } =
    typeof border === 'number' ? { bottom: border, side: border, top: border } : border;
  return {
    images: {
      sizing: { bottomHeight: bottom, leftWidth: side, rightWidth: side, topHeight: top },
    },
    inputs,
    paths: { simpleOutsideBorder: { cornerRadiusX: 80 } },
  };
};
const input = (name: string, anchor: string, align: string, x: number, y: number) => ({
  align,
  anchor,
  image: name,
  name,
  offsets: { normal: { x, y } },
});

describe('layoutDeviceBody', () => {
  it('puts the bezel around the screen and the side buttons on it, in points', () => {
    const body = layoutDeviceBody({
      chrome: chrome([
        input('volume-up', 'left', 'leading', 8, 221),
        input('power', 'right', 'leading', -8, 262),
      ]),
      display: { cornerRadiusUL: 62, height: 2622, scale: 3, width: 1206 },
      imageSizes: { 'power': { height: 101, width: 16 }, 'volume-up': { height: 64, width: 16 } },
      model: 'iPhone 17 Pro',
    });
    expect(body).toEqual({
      buttons: [
        { length: 64, offset: 221, side: 'left' },
        { length: 101, offset: 262, side: 'right' },
      ],
      height: 910,
      model: 'iPhone 17 Pro',
      radius: 80,
      screen: { height: 874, radius: 62, width: 402, x: 18, y: 18 },
      width: 438,
    });
  });

  it('measures a trailing top button from the right edge and finds the home button', () => {
    const body = layoutDeviceBody({
      chrome: chrome(
        [input('power', 'top', 'trailing', -65, 8), input('home', 'bottom', 'center', 0, -65)],
        { bottom: 83, side: 47, top: 83 },
      ),
      display: { cornerRadiusUL: 0, height: 2048, scale: 2, width: 1536 },
      imageSizes: { home: { height: 50, width: 50 }, power: { height: 16, width: 60 } },
      model: 'iPad (9th generation)',
    });
    expect(body.width).toBe(862);
    expect(body.buttons).toEqual([{ length: 60, offset: 737, side: 'top' }]);
    expect(body.homeButton).toEqual({ diameter: 50, y: 1190 - 65 + 25 });
  });

  it('lays a foldable out closed, and opened on its side from its inner display', () => {
    const body = layoutDeviceBody({
      chrome: {
        images: {
          sizing: { bottomHeight: 14, leftWidth: 26, rightWidth: 22, topHeight: 14 },
        },
        inputs: [],
        paths: { simpleOutsideBorder: { cornerRadiusX: 80 } },
      },
      display: { cornerRadiusUL: 8, cornerRadiusUR: 59, height: 2034, scale: 3, width: 1398 },
      imageSizes: {},
      inner: {
        chrome: chrome([], 17),
        display: { cornerRadiusUL: 55, cornerRadiusUR: 55, height: 2853, scale: 3, width: 2007 },
      },
      model: 'iPhone Duo',
    });
    expect(body).toMatchObject({ height: 706, screen: { radius: 59, x: 26, y: 14 }, width: 514 });
    expect(body.fold).toEqual({
      height: 703,
      hingeRadius: 8,
      screen: { height: 669, radius: 55, width: 951, x: 17, y: 17 },
      width: 985,
    });
  });

  it('leaves out a button whose image is missing', () => {
    const body = layoutDeviceBody({
      chrome: chrome([input('power', 'right', 'leading', -8, 262)]),
      display: { cornerRadiusUL: 62, height: 2622, scale: 3, width: 1206 },
      imageSizes: {},
      model: 'iPhone 17',
    });
    expect(body.buttons).toEqual([]);
  });
});

describe('findDeviceType', () => {
  it('follows a renamed Simulator to its device type', () => {
    const type = { bundlePath: '/Types/A.simdevicetype', identifier: 'type.A', name: 'iPhone 17' };
    const simctl = {
      devices: { 'iOS-27-2': [{ deviceTypeIdentifier: 'type.A', name: 'Mine', udid: 'U1' }] },
      devicetypes: [type],
    };
    expect(findDeviceType(simctl, 'U1')).toEqual(type);
    expect(findDeviceType(simctl, 'U2')).toBeUndefined();
  });
});

describe('pdfPageSize', () => {
  it('reads the media box', () => {
    expect(pdfPageSize('/Type /Page /MediaBox [0 0 16 101] >>')).toEqual({
      height: 101,
      width: 16,
    });
    expect(pdfPageSize('not a pdf')).toBeUndefined();
  });
});
