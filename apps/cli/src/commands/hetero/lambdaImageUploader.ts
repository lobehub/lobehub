import { createFileStoreImageUploader } from '@lobechat/heterogeneous-agents/spawn';

import { getTrpcClient } from '../../api/client';

/**
 * Uploader for tool_result images (CC `Read` on an image file), on the CLI's
 * authenticated lambda client: the persisted event then carries a
 * `{ fileId, url }` reference instead of heavy base64. The client is built at
 * the first upload, so a prewarmed run can create this before its token exists.
 */
export const createLambdaImageUploader = () =>
  createFileStoreImageUploader(async () => {
    const lambda = await getTrpcClient();
    return {
      abortS3Upload: (input) => lambda.upload.abortS3Upload.mutate(input),
      checkFileHash: (input) => lambda.file.checkFileHash.mutate(input),
      createFile: (input) => lambda.file.createFile.mutate(input),
      createS3PreSignedUrl: (input) => lambda.upload.createS3PreSignedUrl.mutate(input),
    };
  });
