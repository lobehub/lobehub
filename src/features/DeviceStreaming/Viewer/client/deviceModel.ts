import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';

// Real iPhones are about 72 mm across 418 points, so sizes seen on the back hold for any screen.
const PHONE_WIDTH = 418;

export interface CameraLayout {
  bump?: { height: number; radius: number; width: number; x: number; y: number };
  flash?: { x: number; y: number };
  lenses: Array<{ x: number; y: number }>;
  lensRadius: number;
  scanner?: { x: number; y: number };
}

const scaled = (layout: CameraLayout): CameraLayout => {
  const s = (value: number) => value * PHONE_WIDTH;
  const at = ({ x, y }: { x: number; y: number }) => ({ x: s(x), y: s(y) });
  return {
    ...(layout.bump && {
      bump: {
        height: s(layout.bump.height),
        radius: s(layout.bump.radius),
        width: s(layout.bump.width),
        ...at(layout.bump),
      },
    }),
    ...(layout.flash && { flash: at(layout.flash) }),
    ...(layout.scanner && { scanner: at(layout.scanner) }),
    lensRadius: s(layout.lensRadius),
    lenses: layout.lenses.map(at),
  };
};

const SINGLE = scaled({
  flash: { x: 0.31, y: 0.16 },
  lensRadius: 0.075,
  lenses: [{ x: 0.16, y: 0.16 }],
});
const TABLET = scaled({ lensRadius: 0.075, lenses: [{ x: 0.17, y: 0.17 }] });
const DUAL = scaled({
  bump: { height: 0.47, radius: 0.125, width: 0.25, x: 0.055, y: 0.055 },
  flash: { x: 0.385, y: 0.18 },
  lensRadius: 0.092,
  lenses: [
    { x: 0.18, y: 0.18 },
    { x: 0.18, y: 0.4 },
  ],
});
const TRIPLE = scaled({
  bump: { height: 0.5, radius: 0.14, width: 0.5, x: 0.05, y: 0.05 },
  flash: { x: 0.46, y: 0.13 },
  lensRadius: 0.095,
  lenses: [
    { x: 0.175, y: 0.175 },
    { x: 0.175, y: 0.425 },
    { x: 0.4, y: 0.3 },
  ],
  scanner: { x: 0.46, y: 0.47 },
});
const TRIPLE_PLATEAU = scaled({
  bump: { height: 0.5, radius: 0.15, width: 0.92, x: 0.04, y: 0.04 },
  flash: { x: 0.85, y: 0.15 },
  lensRadius: 0.1,
  lenses: [
    { x: 0.18, y: 0.17 },
    { x: 0.18, y: 0.41 },
    { x: 0.41, y: 0.29 },
  ],
  scanner: { x: 0.85, y: 0.43 },
});
const SINGLE_PLATEAU = scaled({
  bump: { height: 0.25, radius: 0.125, width: 0.92, x: 0.04, y: 0.04 },
  flash: { x: 0.85, y: 0.165 },
  lensRadius: 0.095,
  lenses: [{ x: 0.17, y: 0.165 }],
});

export const cameraLayout = (model: string): CameraLayout => {
  if (model.startsWith('iPad')) return TABLET;
  if (model.startsWith('iPhone Air')) return SINGLE_PLATEAU;
  if (/^iPod|^iPhone (?:SE|Xʀ|[678]\D|[678]$|\d+e\b)/.test(model)) return SINGLE;
  const pro = /^iPhone (\d+) Pro/.exec(model);
  if (pro) return Number(pro[1]) >= 17 ? TRIPLE_PLATEAU : TRIPLE;
  return DUAL;
};

export const bodyThickness = ({ model }: Pick<DeviceBody, 'model'>) => {
  if (model.startsWith('iPad')) return 30;
  return model.startsWith('iPhone Air') ? 33 : 48;
};
