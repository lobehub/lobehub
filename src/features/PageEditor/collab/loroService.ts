import { genServiceId, type IEditor } from '@lobehub/editor';
import type { LoroService } from '@lobehub/editor/loro';

// The Loro plugin's service id by name, so reading it does not load Loro (and its
// WebAssembly) before a page joins a room. The kernel looks services up by name.
const ILoroServiceId = genServiceId<LoroService>('LoroService');

/** The Loro plugin's service on a page editor in a room; null outside one. */
export const loroServiceOf = (editor: IEditor | undefined | null): LoroService | null =>
  editor?.requireService(ILoroServiceId) ?? null;
