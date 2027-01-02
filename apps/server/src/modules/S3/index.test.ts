// @vitest-environment node
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileS3, S3 } from './index';

// Mock AWS SDK
vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/s3-request-presigner');

// Mock environment variables
vi.mock('@/envs/file', () => ({
  fileEnv: {
    S3_ACCESS_KEY_ID: 'test-access-key',
    S3_BUCKET: 'test-bucket',
    S3_ENABLE_PATH_STYLE: false,
    S3_ENDPOINT: 'https://s3.amazonaws.com',
    S3_PREVIEW_URL_EXPIRE_IN: 7200,
    S3_REGION: 'us-east-1',
    S3_SECRET_ACCESS_KEY: 'test-secret-key',
    S3_SET_ACL: true,
  },
}));

// Mock utilities
vi.mock('@/utils/url', () => ({
  inferContentTypeFromImageUrl: vi.fn(function (key: string) {
    if (key.endsWith('.jpg') || key.endsWith('.jpeg')) return 'image/jpeg';
    if (key.endsWith('.png')) return 'image/png';
    if (key.endsWith('.gif')) return 'image/gif';
    return 'application/octet-stream';
  }),
}));

describe('S3', () => {
  let mockS3ClientSend: ReturnType<typeof vi.fn>;
  let mockGetSignedUrl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Setup S3Client mock
    mockS3ClientSend = vi.fn();
    (S3Client as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
      return {
        config: { requestHandler: {} },
        middlewareStack: { add: vi.fn() },
        send: mockS3ClientSend,
      };
    });

    // Setup getSignedUrl mock
    mockGetSignedUrl = vi.fn().mockResolvedValue('https://presigned-url.example.com');
    (getSignedUrl as unknown as ReturnType<typeof vi.fn>).mockImplementation(mockGetSignedUrl);
  });

  describe('constructor', () => {
    it('should initialize S3 client with correct configuration', () => {
      const testFileEnv = {
        S3_ACCESS_KEY_ID: 'test-access-key',
        S3_BUCKET: 'test-bucket',
        S3_ENABLE_PATH_STYLE: false,
        S3_ENDPOINT: 'https://s3.amazonaws.com',
        S3_PREVIEW_URL_EXPIRE_IN: 7200,
        S3_REGION: 'us-east-1',
        S3_SECRET_ACCESS_KEY: 'test-secret-key',
        S3_SET_ACL: true,
      };

      new S3(
        testFileEnv.S3_ACCESS_KEY_ID,
        testFileEnv.S3_SECRET_ACCESS_KEY,
        testFileEnv.S3_ENDPOINT,
        {
          bucket: testFileEnv.S3_BUCKET,
          forcePathStyle: testFileEnv.S3_ENABLE_PATH_STYLE,
          region: testFileEnv.S3_REGION,
          setAcl: testFileEnv.S3_SET_ACL,
        },
      );

      expect(S3Client).toHaveBeenCalledWith({
        credentials: {
          accessKeyId: 'test-access-key',
          secretAccessKey: 'test-secret-key',
        },
        endpoint: 'https://s3.amazonaws.com',
        forcePathStyle: false,
        region: 'us-east-1',
        requestChecksumCalculation: 'WHEN_REQUIRED',
        requestHandler: expect.objectContaining({ handle: expect.any(Function) }),
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    });

    it('should use default region when S3_REGION is not set', () => {
      const testEnvWithoutRegion = {
        S3_ACCESS_KEY_ID: 'test-access-key',
        S3_BUCKET: 'test-bucket',
        S3_ENABLE_PATH_STYLE: false,
        S3_ENDPOINT: 'https://s3.amazonaws.com',
        S3_PREVIEW_URL_EXPIRE_IN: 7200,
        S3_REGION: '',
        S3_SECRET_ACCESS_KEY: 'test-secret-key',
        S3_SET_ACL: true,
      };

      new S3(
        testEnvWithoutRegion.S3_ACCESS_KEY_ID,
        testEnvWithoutRegion.S3_SECRET_ACCESS_KEY,
        testEnvWithoutRegion.S3_ENDPOINT,
        {
          bucket: testEnvWithoutRegion.S3_BUCKET,
          forcePathStyle: testEnvWithoutRegion.S3_ENABLE_PATH_STYLE,
          region: testEnvWithoutRegion.S3_REGION,
          setAcl: testEnvWithoutRegion.S3_SET_ACL,
        },
      );

      expect(S3Client).toHaveBeenCalledWith(
        expect.objectContaining({
          region: 'us-east-1',
        }),
      );
    });
  });

  describe('connection pool', () => {
    it('limits connections, idle time and stalled requests', async () => {
      // A fresh module, because the pool is built once per process.
      vi.resetModules();
      const { S3Client: FreshS3Client } = await import('@aws-sdk/client-s3');
      vi.mocked(FreshS3Client).mockImplementation(function () {
        return { config: { requestHandler: {} }, middlewareStack: { add: vi.fn() } } as any;
      });
      const { createS3Client } = await import('./client');

      createS3Client({
        accessKeyId: 'key',
        endpoint: 'https://s3.amazonaws.com',
        region: 'us-east-1',
        secretAccessKey: 'secret',
      });

      expect(FreshS3Client).toHaveBeenCalledWith({
        requestHandler: {
          httpAgent: { keepAlive: true, maxSockets: 256, timeout: 60_000 },
          httpsAgent: { keepAlive: true, maxSockets: 256, timeout: 60_000 },
          socketTimeout: 120_000,
        },
      });
    });
  });

  describe('internal endpoint', () => {
    const createS3 = (internalEndpoint?: string) =>
      new S3('test-access-key', 'test-secret-key', 'http://localhost:9000', {
        bucket: 'test-bucket',
        internalEndpoint,
      });

    beforeEach(() => {
      (S3Client as unknown as ReturnType<typeof vi.fn>).mockImplementation(function (config: {
        endpoint: string;
      }) {
        return {
          endpoint: config.endpoint,
          config: { requestHandler: {} },
          middlewareStack: { add: vi.fn() },
          send: vi.fn().mockResolvedValue({}),
        };
      });
    });

    it('sends server-side requests through the internal endpoint', async () => {
      const s3 = createS3('http://rustfs:9000');

      await s3.getFileMetadata('file.png');

      const clients = (S3Client as unknown as ReturnType<typeof vi.fn>).mock.results.map(
        (result) => result.value,
      );
      const internalClient = clients.find((client) => client.endpoint === 'http://rustfs:9000');
      const publicClient = clients.find((client) => client.endpoint === 'http://localhost:9000');
      expect(internalClient.send).toHaveBeenCalledTimes(1);
      expect(publicClient.send).not.toHaveBeenCalled();
    });

    it('signs URLs for the public endpoint that browsers open', async () => {
      const s3 = createS3('http://rustfs:9000');

      await s3.createPreSignedUrl('file.png');
      await s3.createPreSignedUrlForPreview('file.png');

      for (const [client] of mockGetSignedUrl.mock.calls) {
        expect(client.endpoint).toBe('http://localhost:9000');
      }
      expect(mockGetSignedUrl).toHaveBeenCalledTimes(2);
    });

    it('uses a single client when no internal endpoint is configured', () => {
      createS3();

      expect(S3Client).toHaveBeenCalledTimes(1);
    });
  });
});

describe('FileS3', () => {
  let mockS3ClientSend: ReturnType<typeof vi.fn>;
  let mockGetSignedUrl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Setup S3Client mock
    mockS3ClientSend = vi.fn();
    (S3Client as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
      return {
        config: { requestHandler: {} },
        middlewareStack: { add: vi.fn() },
        send: mockS3ClientSend,
      };
    });

    // Setup getSignedUrl mock
    mockGetSignedUrl = vi.fn().mockResolvedValue('https://presigned-url.example.com');
    (getSignedUrl as unknown as ReturnType<typeof vi.fn>).mockImplementation(mockGetSignedUrl);
  });

  describe('constructor', () => {
    it('should initialize S3 client with correct configuration', () => {
      new FileS3();

      expect(S3Client).toHaveBeenCalledWith({
        credentials: {
          accessKeyId: 'test-access-key',
          secretAccessKey: 'test-secret-key',
        },
        endpoint: 'https://s3.amazonaws.com',
        forcePathStyle: false,
        region: 'us-east-1',
        requestChecksumCalculation: 'WHEN_REQUIRED',
        requestHandler: expect.objectContaining({ handle: expect.any(Function) }),
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    });

    it('should use default region when S3_REGION is not set', () => {
      vi.doMock('@/envs/file', () => ({
        fileEnv: {
          S3_ACCESS_KEY_ID: 'test-access-key',
          S3_BUCKET: 'test-bucket',
          S3_ENABLE_PATH_STYLE: false,
          S3_ENDPOINT: 'https://s3.amazonaws.com',
          S3_PREVIEW_URL_EXPIRE_IN: 7200,
          S3_REGION: '',
          S3_SECRET_ACCESS_KEY: 'test-secret-key',
          S3_SET_ACL: true,
        },
      }));

      new FileS3();

      expect(S3Client).toHaveBeenCalledWith(
        expect.objectContaining({
          region: 'us-east-1',
        }),
      );
    });
  });

  describe('deleteFile', () => {
    it('should delete a file with the correct parameters', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      await s3.deleteFile('test-key.txt');

      expect(DeleteObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'test-key.txt',
      });
      expect(mockS3ClientSend).toHaveBeenCalled();
    });

    it('should handle deletion errors', async () => {
      const s3 = new FileS3();
      const error = new Error('Delete failed');
      mockS3ClientSend.mockRejectedValue(error);

      await expect(s3.deleteFile('test-key.txt')).rejects.toThrow('Delete failed');
    });
  });

  describe('listFileKeys', () => {
    it('lists one bounded page of keys under the prefix', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        Contents: [{ Key: 'downloads/2026-10-30/a' }, {}, { Key: 'downloads/2026-10-31/b' }],
      });

      await expect(s3.listFileKeys('downloads/', 50)).resolves.toEqual([
        'downloads/2026-10-30/a',
        'downloads/2026-10-31/b',
      ]);
      expect(ListObjectsV2Command).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        MaxKeys: 50,
        Prefix: 'downloads/',
      });
    });

    it('answers no keys for an empty prefix', async () => {
      mockS3ClientSend.mockResolvedValue({});

      await expect(new FileS3().listFileKeys('downloads/')).resolves.toEqual([]);
    });
  });

  describe('deleteFiles', () => {
    it('should delete multiple files with correct parameters', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const keys = ['file1.txt', 'file2.txt', 'file3.txt'];
      await s3.deleteFiles(keys);

      expect(DeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Delete: {
          Objects: [{ Key: 'file1.txt' }, { Key: 'file2.txt' }, { Key: 'file3.txt' }],
        },
      });
      expect(mockS3ClientSend).toHaveBeenCalled();
    });

    it('should split more than 1000 keys into multiple requests', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const keys = Array.from({ length: 2001 }, (_, i) => `file${i}.txt`);
      await s3.deleteFiles(keys);

      expect(mockS3ClientSend).toHaveBeenCalledTimes(3);
      const sizes = vi
        .mocked(DeleteObjectsCommand)
        .mock.calls.map(([input]) => input.Delete!.Objects!.length);
      expect(sizes).toEqual([1000, 1000, 1]);
    });

    it('should handle empty array', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      await s3.deleteFiles([]);

      expect(DeleteObjectsCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Delete: {
          Objects: [],
        },
      });
    });
  });

  describe('getFileContent', () => {
    it('should retrieve file content as string', async () => {
      const s3 = new FileS3();
      const mockContent = 'Hello, World!';
      mockS3ClientSend.mockResolvedValue({
        Body: {
          transformToString: vi.fn().mockResolvedValue(mockContent),
        },
      });

      const result = await s3.getFileContent('test-file.txt');

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'test-file.txt',
      });
      expect(result).toBe(mockContent);
    });

    it('requests only a bounded byte range for a content preview', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        Body: { transformToString: vi.fn().mockResolvedValue('# Preview') },
      });

      await s3.getFileContent('preview.md', 8192);

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'preview.md',
        Range: 'bytes=0-8191',
      });
    });

    it('should throw error when response body is missing', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        Body: undefined,
      });

      await expect(s3.getFileContent('test-file.txt')).rejects.toThrow(
        'No body in response with test-file.txt',
      );
    });
  });

  describe('getFileByteArray', () => {
    it('should retrieve file content as byte array', async () => {
      const s3 = new FileS3();
      const mockBytes = new Uint8Array([1, 2, 3, 4, 5]);
      mockS3ClientSend.mockResolvedValue({
        Body: {
          transformToByteArray: vi.fn().mockResolvedValue(mockBytes),
        },
      });

      const result = await s3.getFileByteArray('test-file.bin');

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'test-file.bin',
      });
      expect(result).toEqual(mockBytes);
    });

    it('should throw error when response body is missing', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        Body: undefined,
      });

      await expect(s3.getFileByteArray('test-file.bin')).rejects.toThrow(
        'No body in response with test-file.bin',
      );
    });
  });

  describe('getFileMetadata', () => {
    it('should retrieve file metadata with content length and type', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        ContentLength: 1024,
        ContentType: 'image/png',
      });

      const result = await s3.getFileMetadata('test-file.png');

      expect(HeadObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'test-file.png',
      });
      expect(result).toEqual({
        contentLength: 1024,
        contentType: 'image/png',
      });
    });

    it('should return 0 for content length when not provided', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        ContentType: 'application/octet-stream',
      });

      const result = await s3.getFileMetadata('test-file.bin');

      expect(result).toEqual({
        contentLength: 0,
        contentType: 'application/octet-stream',
      });
    });

    it('should handle missing content type', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({
        ContentLength: 2048,
      });

      const result = await s3.getFileMetadata('test-file.bin');

      expect(result).toEqual({
        contentLength: 2048,
        contentType: undefined,
      });
    });

    it('should handle S3 errors', async () => {
      const s3 = new FileS3();
      const error = new Error('File not found');
      mockS3ClientSend.mockRejectedValue(error);

      await expect(s3.getFileMetadata('non-existent-file.txt')).rejects.toThrow('File not found');
    });
  });

  describe('uploadBuffer ACL', () => {
    it('grants public-read under S3_SET_ACL unless the object is private', async () => {
      const s3 = new FileS3();
      const body = Buffer.from('{}');

      await s3.uploadBuffer('files/public.json', body, 'application/json');
      expect(PutObjectCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ ACL: 'public-read', Key: 'files/public.json' }),
      );

      await s3.uploadBuffer('exports/u/personal/x.json', body, 'application/json', undefined, {
        private: true,
      });
      expect(PutObjectCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ ACL: undefined, Key: 'exports/u/personal/x.json' }),
      );
    });
  });

  describe('createPreSignedUrl', () => {
    it('should create presigned URL for upload with ACL', async () => {
      const s3 = new FileS3();

      const result = await s3.createPreSignedUrl('upload-file.txt');

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Bucket: 'test-bucket',
        Key: 'upload-file.txt',
      });
      expect(mockGetSignedUrl).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        expiresIn: 3600,
      });
      expect(result).toBe('https://presigned-url.example.com');
    });

    it('binds the declared content length into the PUT command', async () => {
      const s3 = new FileS3();

      await s3.createPreSignedUrl('upload-file.txt', 123);

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Bucket: 'test-bucket',
        ContentLength: 123,
        Key: 'upload-file.txt',
      });
    });
  });

  describe('createPreSignedUpload', () => {
    it('should return upload headers required by the signed PUT request', async () => {
      const s3 = new FileS3();

      const result = await s3.createPreSignedUpload('upload-file.txt');

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Bucket: 'test-bucket',
        Key: 'upload-file.txt',
      });
      expect(result).toEqual({
        headers: { 'x-amz-acl': 'public-read' },
        url: 'https://presigned-url.example.com',
      });
    });

    it('signs a private upload without the public-read ACL even when the bucket sets one', async () => {
      const s3 = new FileS3();

      const result = await s3.createPreSignedUpload('private-copy.zip', undefined, {
        private: true,
      });

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: undefined,
        Bucket: 'test-bucket',
        Key: 'private-copy.zip',
      });
      expect(result).toEqual({ headers: undefined, url: 'https://presigned-url.example.com' });
    });
  });

  describe('multipart uploads', () => {
    it('should create an upload and sign individual parts', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({ UploadId: 'upload-1' });

      await expect(s3.createMultipartUpload('large.bin', 'application/octet-stream')).resolves.toBe(
        'upload-1',
      );
      await expect(s3.createPreSignedUploadPartUrl('large.bin', 'upload-1', 2)).resolves.toBe(
        'https://presigned-url.example.com',
      );

      expect(CreateMultipartUploadCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Bucket: 'test-bucket',
        ContentType: 'application/octet-stream',
        Key: 'large.bin',
      });
      expect(UploadPartCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'large.bin',
        PartNumber: 2,
        UploadId: 'upload-1',
      });
    });

    it('binds the expected content length into each signed part', async () => {
      const s3 = new FileS3();

      await s3.createPreSignedUploadPartUrl('large.bin', 'upload-1', 2, 123);

      expect(UploadPartCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        ContentLength: 123,
        Key: 'large.bin',
        PartNumber: 2,
        UploadId: 'upload-1',
      });
    });

    it('should complete with ETags returned to the browser', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      await s3.completeMultipartUpload('large.bin', 'upload-1', 2, [
        { ETag: 'etag-2', PartNumber: 2 },
        { ETag: 'etag-1', PartNumber: 1 },
      ]);

      expect(ListPartsCommand).not.toHaveBeenCalled();
      expect(CompleteMultipartUploadCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'large.bin',
        MultipartUpload: {
          Parts: [
            { ETag: 'etag-1', PartNumber: 1 },
            { ETag: 'etag-2', PartNumber: 2 },
          ],
        },
        UploadId: 'upload-1',
      });
    });

    it('should fall back to listing parts when CORS hides ETag', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValueOnce({
        Parts: [
          { ETag: 'etag-2', PartNumber: 2 },
          { ETag: 'etag-1', PartNumber: 1 },
        ],
      });
      mockS3ClientSend.mockResolvedValue({});

      await s3.completeMultipartUpload('large.bin', 'upload-1', 2);

      expect(CompleteMultipartUploadCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'large.bin',
        MultipartUpload: {
          Parts: [
            { ETag: 'etag-1', PartNumber: 1 },
            { ETag: 'etag-2', PartNumber: 2 },
          ],
        },
        UploadId: 'upload-1',
      });
    });

    it('should reject completion when a part is missing', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValueOnce({ Parts: [{ ETag: 'etag-1', PartNumber: 1 }] });

      await expect(s3.completeMultipartUpload('large.bin', 'upload-1', 2)).rejects.toThrow(
        'has 1/2 parts',
      );
      expect(CompleteMultipartUploadCommand).not.toHaveBeenCalled();
    });

    it('validates listed part sizes before completing a reserved upload', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValueOnce({
        Parts: [
          { ETag: 'etag-1', PartNumber: 1, Size: 32 },
          { ETag: 'etag-2', PartNumber: 2, Size: 5 },
        ],
      });
      mockS3ClientSend.mockResolvedValue({});

      await s3.completeMultipartUpload('large.bin', 'upload-1', 2, undefined, {
        partSize: 32,
        size: 37,
      });

      expect(CompleteMultipartUploadCommand).toHaveBeenCalled();
    });

    it('rejects a reserved multipart upload with an unexpected part size', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValueOnce({
        Parts: [
          { ETag: 'etag-1', PartNumber: 1, Size: 31 },
          { ETag: 'etag-2', PartNumber: 2, Size: 6 },
        ],
      });

      await expect(
        s3.completeMultipartUpload('large.bin', 'upload-1', 2, undefined, {
          partSize: 32,
          size: 37,
        }),
      ).rejects.toThrow('unexpected part size');
      expect(CompleteMultipartUploadCommand).not.toHaveBeenCalled();
    });

    it('stops listing parts on the last page even when R2 still returns a next marker', async () => {
      const s3 = new FileS3();
      // Cloudflare R2: the last page reports IsTruncated=false but NextPartNumberMarker='2',
      // and the page after it reports NextPartNumberMarker='0'. The SDK paginator looped on this.
      mockS3ClientSend
        .mockResolvedValueOnce({
          IsTruncated: false,
          NextPartNumberMarker: '2',
          Parts: [
            { ETag: 'etag-1', PartNumber: 1, Size: 32 },
            { ETag: 'etag-2', PartNumber: 2, Size: 5 },
          ],
        })
        .mockResolvedValueOnce({ IsTruncated: false, NextPartNumberMarker: '0' })
        .mockResolvedValue({});

      await s3.completeMultipartUpload('large.bin', 'upload-1', 2, undefined, {
        partSize: 32,
        size: 37,
      });

      expect(ListPartsCommand).toHaveBeenCalledTimes(1);
      expect(CompleteMultipartUploadCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          MultipartUpload: {
            Parts: [
              { ETag: 'etag-1', PartNumber: 1 },
              { ETag: 'etag-2', PartNumber: 2 },
            ],
          },
        }),
      );
    });

    it('continues listing when the truncation flag is absent and the marker advances', async () => {
      const s3 = new FileS3();
      mockS3ClientSend
        .mockResolvedValueOnce({
          NextPartNumberMarker: '1',
          Parts: [{ ETag: 'etag-1', PartNumber: 1 }],
        })
        .mockResolvedValueOnce({
          IsTruncated: false,
          Parts: [{ ETag: 'etag-2', PartNumber: 2 }],
        })
        .mockResolvedValue({});

      await s3.completeMultipartUpload('large.bin', 'upload-1', 2);

      expect(ListPartsCommand).toHaveBeenCalledTimes(2);
      expect(ListPartsCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ PartNumberMarker: '1' }),
      );
      expect(CompleteMultipartUploadCommand).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])(
      'rejects an oversized part listing before another request (IsTruncated=%s)',
      async (isTruncated) => {
        const s3 = new FileS3();
        mockS3ClientSend
          .mockResolvedValueOnce({
            IsTruncated: isTruncated,
            NextPartNumberMarker: '2',
            Parts: [
              { ETag: 'etag-1', PartNumber: 1 },
              { ETag: 'etag-2', PartNumber: 2 },
            ],
          })
          .mockResolvedValue({});

        await expect(s3.completeMultipartUpload('large.bin', 'upload-1', 1)).rejects.toThrow(
          'listed more than 1 parts',
        );
        expect(ListPartsCommand).toHaveBeenCalledTimes(1);
        expect(CompleteMultipartUploadCommand).not.toHaveBeenCalled();
      },
    );

    it('follows truncated part listings and stops when the marker does not advance', async () => {
      const s3 = new FileS3();
      mockS3ClientSend
        .mockResolvedValueOnce({
          IsTruncated: true,
          NextPartNumberMarker: '1',
          Parts: [{ ETag: 'etag-1', PartNumber: 1 }],
        })
        .mockResolvedValueOnce({
          IsTruncated: true,
          NextPartNumberMarker: '1',
          Parts: [
            { ETag: 'etag-1', PartNumber: 1 },
            { ETag: 'etag-2', PartNumber: 2 },
          ],
        })
        .mockResolvedValue({});

      await s3.completeMultipartUpload('large.bin', 'upload-1', 2);

      expect(ListPartsCommand).toHaveBeenCalledTimes(2);
      expect(ListPartsCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ PartNumberMarker: '1', UploadId: 'upload-1' }),
      );
      expect(CompleteMultipartUploadCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          MultipartUpload: {
            Parts: [
              { ETag: 'etag-1', PartNumber: 1 },
              { ETag: 'etag-2', PartNumber: 2 },
            ],
          },
        }),
      );
    });

    it('should abort an unfinished upload', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      await s3.abortMultipartUpload('large.bin', 'upload-1');

      expect(AbortMultipartUploadCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'large.bin',
        UploadId: 'upload-1',
      });
    });
  });

  describe('createPreSignedUrlForPreview', () => {
    it('should create presigned URL for preview with default expiration', async () => {
      const s3 = new FileS3();

      const result = await s3.createPreSignedUrlForPreview('preview-file.jpg');

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'preview-file.jpg',
      });
      expect(mockGetSignedUrl).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        expiresIn: 7200,
      });
      expect(result).toBe('https://presigned-url.example.com');
    });

    it('should create presigned URL for preview with custom expiration', async () => {
      const s3 = new FileS3();

      await s3.createPreSignedUrlForPreview('preview-file.jpg', 1800);

      expect(mockGetSignedUrl).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        expiresIn: 1800,
      });
    });
  });

  describe('createPreSignedUrlForDownload', () => {
    it('should request attachment delivery with an encoded file name', async () => {
      const s3 = new FileS3();

      const result = await s3.createPreSignedUrlForDownload('video-file.mp4', '拼贴 动画.mp4');

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'video-file.mp4',
        ResponseContentDisposition:
          "attachment; filename*=UTF-8''%E6%8B%BC%E8%B4%B4%20%E5%8A%A8%E7%94%BB.mp4",
      });
      expect(mockGetSignedUrl).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        expiresIn: 7200,
      });
      expect(result).toBe('https://presigned-url.example.com');
    });
  });

  describe('uploadBuffer', () => {
    it('should upload buffer with correct parameters', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const buffer = Buffer.from('test data');
      await s3.uploadBuffer('test-file.bin', buffer, 'application/octet-stream');

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Body: buffer,
        Bucket: 'test-bucket',
        ContentType: 'application/octet-stream',
        Key: 'test-file.bin',
      });
      expect(mockS3ClientSend).toHaveBeenCalled();
    });

    it('keeps a private upload private even when uploads are public by default', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const buffer = Buffer.from('{}');
      await s3.uploadBuffer('exports/u/t.json', buffer, 'application/json', undefined, {
        private: true,
      });

      expect(PutObjectCommand).toHaveBeenCalledWith(
        expect.objectContaining({ ACL: undefined, Key: 'exports/u/t.json' }),
      );
    });

    it('should upload buffer without content type', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const buffer = Buffer.from('test data');
      await s3.uploadBuffer('test-file.bin', buffer);

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Body: buffer,
        Bucket: 'test-bucket',
        ContentType: undefined,
        Key: 'test-file.bin',
      });
    });
  });

  describe('uploadStream', () => {
    async function* chunksOf(...chunks: string[]) {
      for (const chunk of chunks) yield chunk;
    }

    const sentBodies = (command: unknown) =>
      (command as ReturnType<typeof vi.fn>).mock.calls.map(([input]) =>
        Buffer.from(input.Body).toString(),
      );

    it('sends content that fits in one part as a single private PutObject', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const result = await s3.uploadStream(
        'exports/u/t.json',
        chunksOf('{"a":', '1}'),
        'application/json',
        {
          partSize: 8,
          private: true,
        },
      );

      expect(result).toEqual({ size: 7 });
      expect(CreateMultipartUploadCommand).not.toHaveBeenCalled();
      expect(PutObjectCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          ACL: undefined,
          ContentType: 'application/json',
          Key: 'exports/u/t.json',
        }),
      );
      expect(sentBodies(PutObjectCommand)).toEqual(['{"a":1}']);
    });

    it('uploads larger content in equal-sized parts while it is produced', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockImplementation(async (command: unknown) => {
        if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-1' };
        if (command instanceof UploadPartCommand) {
          return { ETag: `etag-${(UploadPartCommand as any).mock.calls.length}` };
        }
        return {};
      });

      const result = await s3.uploadStream(
        'exports/u/t.json',
        chunksOf('abc', 'defghij', '', 'klmnopqrstu', 'v'),
        'application/json',
        { partSize: 5, private: true },
      );

      expect(result).toEqual({ size: 22 });
      expect(CreateMultipartUploadCommand).toHaveBeenCalledWith(
        expect.objectContaining({ ACL: undefined, Key: 'exports/u/t.json' }),
      );
      // Every part but the last has exactly the part size (Cloudflare R2 requires this).
      expect(sentBodies(UploadPartCommand)).toEqual(['abcde', 'fghij', 'klmno', 'pqrst', 'uv']);
      expect((UploadPartCommand as any).mock.calls.map(([input]: any) => input.PartNumber)).toEqual(
        [1, 2, 3, 4, 5],
      );
      expect(CompleteMultipartUploadCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'exports/u/t.json',
        MultipartUpload: {
          Parts: [1, 2, 3, 4, 5].map((n) => ({ ETag: `etag-${n}`, PartNumber: n })),
        },
        UploadId: 'upload-1',
      });
      expect(PutObjectCommand).not.toHaveBeenCalled();
    });

    it('aborts the multipart upload when producing the content fails', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockImplementation(async (command: unknown) => {
        if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-1' };
        if (command instanceof UploadPartCommand) return { ETag: 'etag' };
        return {};
      });
      async function* failing() {
        yield 'abcdefgh';
        throw new Error('db timeout');
      }

      await expect(
        s3.uploadStream('exports/u/t.json', failing(), 'application/json', { partSize: 5 }),
      ).rejects.toThrow('db timeout');

      expect(AbortMultipartUploadCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'exports/u/t.json',
        UploadId: 'upload-1',
      });
      expect(CompleteMultipartUploadCommand).not.toHaveBeenCalled();
    });

    it('copies each byte of a chunk spanning many parts only once', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockImplementation(async (command: unknown) => {
        if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-1' };
        if (command instanceof UploadPartCommand) return { ETag: 'etag' };
        return {};
      });
      const concat = vi.spyOn(Buffer, 'concat');

      try {
        await s3.uploadStream('exports/u/t.json', chunksOf('abcdefghijklmnopqrstuvw'), 'x', {
          partSize: 5,
        });

        expect(sentBodies(UploadPartCommand)).toEqual(['abcde', 'fghij', 'klmno', 'pqrst', 'uvw']);
        // Re-copying the remainder of the chunk for every part would add up to far more.
        const copied = concat.mock.results.reduce((sum, r) => sum + (r.value as Buffer).length, 0);
        expect(copied).toBe(23);
      } finally {
        concat.mockRestore();
      }
    });

    it('aborts the multipart upload while the producer is still blocked', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockImplementation(async (command: unknown) => {
        if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-1' };
        if (command instanceof UploadPartCommand) return { ETag: 'etag' };
        return {};
      });
      const controller = new AbortController();
      async function* stalled() {
        yield 'abcdefgh';
        await new Promise(() => {});
      }

      const upload = s3.uploadStream('exports/u/t.json', stalled(), 'x', {
        abortSignal: controller.signal,
        partSize: 5,
      });
      await vi.waitFor(() => expect(UploadPartCommand).toHaveBeenCalledTimes(1));
      controller.abort(new Error('deadline'));

      await expect(upload).rejects.toThrow('deadline');
      expect(AbortMultipartUploadCommand).toHaveBeenCalledWith({
        Bucket: 'test-bucket',
        Key: 'exports/u/t.json',
        UploadId: 'upload-1',
      });
      expect(CompleteMultipartUploadCommand).not.toHaveBeenCalled();
    });

    it('stores nothing when the signal aborts before the content ends', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});
      const controller = new AbortController();
      async function* aborting() {
        yield 'abc';
        controller.abort(new Error('deadline'));
      }

      await expect(
        s3.uploadStream('exports/u/t.json', aborting(), 'application/json', {
          abortSignal: controller.signal,
        }),
      ).rejects.toThrow('deadline');

      expect(PutObjectCommand).not.toHaveBeenCalled();
    });
  });

  describe('uploadContent', () => {
    it('should upload string content with correct parameters', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const content = 'Hello, World!';
      await s3.uploadContent('test-file.txt', content);

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Body: content,
        Bucket: 'test-bucket',
        Key: 'test-file.txt',
      });
      expect(mockS3ClientSend).toHaveBeenCalled();
    });

    it('should handle empty content', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      await s3.uploadContent('empty.txt', '');

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Body: '',
        Bucket: 'test-bucket',
        Key: 'empty.txt',
      });
    });
  });

  describe('uploadMedia', () => {
    it('should upload media with correct content type and cache control for JPEG', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const buffer = Buffer.from('fake image data');
      await s3.uploadMedia('image.jpg', buffer);

      expect(PutObjectCommand).toHaveBeenCalledWith({
        ACL: 'public-read',
        Body: buffer,
        Bucket: 'test-bucket',
        CacheControl: expect.stringContaining('public, max-age='),
        ContentType: 'image/jpeg',
        Key: 'image.jpg',
      });
      expect(mockS3ClientSend).toHaveBeenCalled();
    });

    it('should upload media with correct content type for PNG', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const buffer = Buffer.from('fake image data');
      await s3.uploadMedia('image.png', buffer);

      expect(PutObjectCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          ContentType: 'image/png',
          Key: 'image.png',
        }),
      );
    });

    it('should upload media with correct content type for GIF', async () => {
      const s3 = new FileS3();
      mockS3ClientSend.mockResolvedValue({});

      const buffer = Buffer.from('fake image data');
      await s3.uploadMedia('animation.gif', buffer);

      expect(PutObjectCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          ContentType: 'image/gif',
          Key: 'animation.gif',
        }),
      );
    });
  });
});
