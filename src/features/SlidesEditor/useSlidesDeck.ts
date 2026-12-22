import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import { deckReplica } from './replica';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export const isPptxFile = (file: { fileType?: string | null; name?: string | null }) =>
  file.fileType === PPTX_MIME || !!file.name?.toLowerCase().endsWith('.pptx');

export const useSlidesEditorEnabled = () => useUserStore(labPreferSelectors.enableSlidesEditor);

/** The deck a file belongs to; any file id it ever had opens the latest version. */
export const useSlidesDeck = (fileId?: string) => {
  const { data, error, revalidate } = deckReplica.useReplica(fileId, { revalidateOnMount: true });
  return { data, error, isLoading: !!fileId && !data && !error, revalidate };
};

/** Editing needs a pointer and room for the slide; phones get the preview. */
export const useCanEditOnDevice = () => !useServerConfigStore((s) => s.isMobile);
