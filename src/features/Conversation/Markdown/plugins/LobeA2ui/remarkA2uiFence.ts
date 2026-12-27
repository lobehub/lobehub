import { visit } from 'unist-util-visit';

import { A2UI_FENCE_LANGUAGE, readInlineVariant } from './inlineSurface';

export const LOBE_A2UI_TAG = 'lobeA2ui';

export const remarkA2uiFence = () => (tree: any) => {
  let fenceIndex = 0;
  visit(tree, 'code', (node, index, parent) => {
    if (!parent || index == null || node.lang !== A2UI_FENCE_LANGUAGE) return;

    parent.children.splice(index, 1, {
      data: {
        hChildren: [{ type: 'text', value: node.value ?? '' }],
        hName: LOBE_A2UI_TAG,
        hProperties: { index: fenceIndex++, variant: readInlineVariant(node.meta) },
      },
      position: node.position,
      type: `${LOBE_A2UI_TAG}Block`,
    });
  });
};
