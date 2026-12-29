import { createLambdaClient } from '../api/client';
import { uploadLocalFile } from '../utils/uploadLocalFile';
import type { ImageUploader } from './file';

/** Uploads images with the device's credentials; none when tools may not use any. */
export const createImageUploader = (
  auth: Parameters<typeof createLambdaClient>[0] | undefined,
): ImageUploader | undefined =>
  auth && ((filePath) => uploadLocalFile(createLambdaClient(auth), filePath));
