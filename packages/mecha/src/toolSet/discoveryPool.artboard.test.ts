import { builtinTools } from '@lobechat/builtin-tools';
import { getFeatureDisabledToolIds } from '@lobechat/builtin-tools/featureGates';
import { describe, expect, it } from 'vitest';

import { resolveDiscoveryPool } from './discoveryPool';

// The tools' own identifiers; mecha does not depend on their packages.
const ARTBOARD = 'builtin-artboard';
const CANVAS = 'lobe-canvas';

/** What the activator can reach in an ordinary conversation, outside any project. */
const discoverable = (enableArtboard?: boolean) => {
  const { manifestMap } = resolveDiscoveryPool({
    builtinTools,
    disabledPluginIds: getFeatureDisabledToolIds({ enableArtboard }),
    enabledManifests: new Map(),
    executionTarget: 'sandbox',
  });
  return [ARTBOARD, CANVAS].filter((id) => !!manifestMap[id]);
};

describe('artboard replaces Canvas in tool discovery', () => {
  it('offers only the artboard with the flag on', () => {
    expect(discoverable(true)).toEqual([ARTBOARD]);
  });

  it('keeps offering only Canvas while the flag is off', () => {
    expect(discoverable(false)).toEqual([CANVAS]);
    expect(discoverable(undefined)).toEqual([CANVAS]);
  });
});
