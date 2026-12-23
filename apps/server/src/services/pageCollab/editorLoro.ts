import type { HeadlessEditorOptions } from '@lobehub/editor/headless';
import { LoroPlugin as EditorLoroPlugin } from '@lobehub/editor/loro';

export { ILoroService } from '@lobehub/editor/loro';

type HeadlessPluginConstructor = Extract<
  NonNullable<HeadlessEditorOptions['additionalPlugins']>[number],
  abstract new (...args: any[]) => unknown
>;

// As with the Yjs plugin: `./headless` bundles its own copy of the kernel types.
export const LoroPlugin = EditorLoroPlugin as unknown as HeadlessPluginConstructor;
