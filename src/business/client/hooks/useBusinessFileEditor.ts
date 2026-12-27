import type { ComponentType, ReactNode } from 'react';

export interface BusinessFileEditorParams {
  file?: { fileType?: string | null; name?: string | null };
  /** Undefined when the previewed file cannot be edited, e.g. somebody else's shared file. */
  fileId?: string;
  /** The library no longer has this file; an editor may still know its latest version. */
  missing: boolean;
}

export interface BusinessFileEditor {
  /** Fills the preview body. It shows `fallback`, the read-only viewer, when it cannot open. */
  Editor?: ComponentType<{ fallback: ReactNode }>;
  /** What the preview shows instead of the file it was opened with: the latest version. */
  file: { fileId: string; name: string; url: string };
  revalidate: () => Promise<unknown>;
}

interface BusinessFileEditorResult {
  editor?: BusinessFileEditor;
  isLoading: boolean;
  /** Shown while the file is looked up, so an editor's own loading screen starts right away. */
  Loading?: ComponentType;
}

/** An editor for the file in the preview portal. The default offers none. */
export const useBusinessFileEditor = (
  _params: BusinessFileEditorParams,
): BusinessFileEditorResult => ({ isLoading: false });
