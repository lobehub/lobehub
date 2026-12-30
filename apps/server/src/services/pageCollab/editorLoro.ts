import type { HeadlessEditorOptions } from '@lobehub/editor/headless';
import { LoroPlugin as EditorLoroPlugin } from '@lobehub/editor/loro';

export { ILoroService } from '@lobehub/editor/loro';

type HeadlessPluginConstructor = Extract<
  NonNullable<HeadlessEditorOptions['additionalPlugins']>[number],
  abstract new (...args: any[]) => unknown
>;

// As with the Yjs plugin: `./headless` bundles its own copy of the kernel types.
export const LoroPlugin = EditorLoroPlugin as unknown as HeadlessPluginConstructor;

/**
 * Makes the editor read-only as it starts, before a later plugin binds. The Loro plugin
 * pulls the room while the editor is created, and an editable editor answers a page that
 * ends in a table, code block or image with a trailing paragraph the room does not hold,
 * which a fork would then write back. Register it before LoroPlugin.
 */
export class ReadOnlyEditorPlugin {
  static readonly pluginName = 'PageForkReadOnlyPlugin';
  destroy() {}
  onInit(editor: { setEditable: (editable: boolean) => void }) {
    editor.setEditable(false);
  }
}

export const ReadOnlyPlugin = ReadOnlyEditorPlugin as unknown as HeadlessPluginConstructor;
