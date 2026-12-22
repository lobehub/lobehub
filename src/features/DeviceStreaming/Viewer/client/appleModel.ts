import { unzipSync } from 'fflate';
import type { AnimationClip, Group, Skeleton } from 'three';
import { USDComposer } from 'three/examples/jsm/loaders/usd/USDComposer.js';
import { USDCParser } from 'three/examples/jsm/loaders/usd/USDCParser.js';

const COLOR = 'Light';
const IN_VARIANT = /^(\/[^/{]+)\/\{\w+=(\w+)\}(\/.+)$/;

type Specs = Record<string, { fields: Record<string, unknown>; specType?: number }>;

/** A device as Xcode has it: skinned meshes on one skeleton, and the clip that moves its hinge. */
export interface AppleModel {
  clip: AnimationClip;
  /** Of the frames `clip` was made with. */
  fps: number;
  group: Group;
  skeleton: Skeleton;
}

/** Puts what `outer` sets for `variant` over the values of the layer it refers to. */
export const applyVariant = (device: Specs, outer: Specs, variant: string) => {
  for (const [path, spec] of Object.entries(outer)) {
    const [, root, name, rest] = IN_VARIANT.exec(path) ?? [];
    if (name !== variant || !('default' in spec.fields)) continue;
    const target = `${root}${rest}`;
    const own = device[target];
    device[target] = own
      ? { ...own, fields: { ...own.fields, default: spec.fields.default } }
      : spec;
  }
};

/** Reads a package of two layers: the first picks a colour for the device in the second. */
export const parseAppleModel = async (bytes: Uint8Array): Promise<AppleModel> => {
  const files = unzipSync(bytes);
  const [outer, device] = Object.keys(files).filter((name) => name.endsWith('.usdc'));
  if (!outer || !device) throw new Error('The device model does not have the expected layers.');
  const parse = (name: string) => new USDCParser().parseData(files[name].slice().buffer);

  const layer = parse(device);
  applyVariant(layer.specsByPath, parse(outer).specsByPath, COLOR);
  const composer = new USDComposer();
  const group = composer.compose(layer, files, {}, device.slice(0, device.lastIndexOf('/')));
  await Promise.all(composer.texturePromises);

  const [clip] = group.animations;
  if (!clip || !group.skeleton) throw new Error('The device model has no hinge.');
  return { clip, fps: composer.fps, group, skeleton: group.skeleton };
};
