// three ships these without types: `USDLoader` drives them, but does not follow a package whose first
// layer only points to the one with the model.

declare module 'three/examples/jsm/loaders/usd/USDCParser.js' {
  export class USDCParser {
    parseData(buffer: ArrayBuffer): {
      specsByPath: Record<string, { fields: Record<string, unknown> }>;
    };
  }
}

declare module 'three/examples/jsm/loaders/usd/USDComposer.js' {
  import type { Group, LoadingManager, Skeleton } from 'three';

  export class USDComposer {
    constructor(manager?: LoadingManager);
    fps: number;
    texturePromises: Promise<unknown>[];
    compose(
      layer: { specsByPath: Record<string, { fields: Record<string, unknown> }> },
      assets: Record<string, Uint8Array>,
      variants: Record<string, string>,
      basePath: string,
    ): Group & { skeleton?: Skeleton };
  }
}
