import type {
  GrepContentParams,
  ReadFileParams,
  UploadedImageRecord,
} from '@lobechat/local-file-shell';
import {
  getLocalImageMimeType,
  readLocalFile as readLocalTextFile,
  readLocalImageFile,
} from '@lobechat/local-file-shell';
import { createContentSearchImpl } from '@lobechat/local-file-shell/content-search';

export {
  editLocalFile,
  globLocalFiles,
  listLocalFiles,
  moveLocalFiles,
  searchLocalFiles,
  writeLocalFile,
} from '@lobechat/local-file-shell';

const contentSearch = createContentSearchImpl();

export const grepContent = (params: GrepContentParams) =>
  contentSearch.grep({ ...params, glob: params.glob ?? params.filePattern });

/** Uploads a local image to file storage with the connected device's credentials. */
export type ImageUploader = (filePath: string) => Promise<UploadedImageRecord | undefined>;

/**
 * Placeholder reason when this process has no credentials tools may upload
 * with. That is always the case on a LobeHub-managed device, which never
 * hands its token to a general-purpose tool, so a retry cannot succeed. Only
 * the preview is ruled out: exportFile uploads through the server instead.
 */
const NO_IMAGE_UPLOADER_MESSAGE =
  'this device cannot upload image previews, so the model cannot view this image. Retrying will not help';

/**
 * `readFile` for a connected device. Images are uploaded to file storage, as
 * the desktop app does, so vision models can see them instead of hitting
 * "Unsupported binary file type"; every other path reads as text. Without an
 * uploader the image degrades to a placeholder that says why.
 */
export const readLocalFile = async (params: ReadFileParams, uploadImage?: ImageUploader) => {
  const imageMimeType = getLocalImageMimeType(params.path);
  if (!imageMimeType) return readLocalTextFile(params);

  if (!uploadImage)
    return readLocalImageFile(params, imageMimeType, {
      describeUploadError: () => NO_IMAGE_UPLOADER_MESSAGE,
      upload: async () => {
        throw new Error(NO_IMAGE_UPLOADER_MESSAGE);
      },
    });

  return readLocalImageFile(params, imageMimeType, { upload: uploadImage });
};
