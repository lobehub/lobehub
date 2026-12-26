import { toast } from '@lobehub/ui';
import { act, renderHook } from '@testing-library/react';
import { fileTypeFromBlob } from 'file-type';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleFileUploadError } from '@/business/client/handleFileUploadError';
import { fileService } from '@/services/file';
import { uploadService } from '@/services/upload';
import { getAudioDuration } from '@/utils/client/audioDuration';
import { getImageDimensions } from '@/utils/client/imageDimensions';
import { getImageThumbhash } from '@/utils/client/imageThumbhash';

import { useFileStore as useStore } from '../../store';
import { normalizeUploadedFileType } from './action';

it('normalizes generic MPEG-TS uploads without treating a script as a video', async () => {
  const body = new Uint8Array(564);
  body[0] = body[188] = body[376] = 0x47;
  const file = new File([body], 'lesson.TS', { type: 'application/octet-stream' });
  expect((await normalizeUploadedFileType(file)).file.type).toBe('video/mp2t');
  const source = new File(['const a=2;'], 'source.ts', { type: 'application/octet-stream' });
  expect((await normalizeUploadedFileType(source)).file).toBe(source);
});

// Mock necessary modules
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
}));

vi.mock('@/business/client/handleFileUploadError', () => ({
  handleFileUploadError: vi.fn(),
}));

vi.mock('@/utils/client/audioDuration', () => ({
  getAudioDuration: vi.fn(),
}));

vi.mock('@/utils/client/imageDimensions', () => ({
  getImageDimensions: vi.fn(),
}));

vi.mock('@/utils/client/imageThumbhash', () => ({
  getImageThumbhash: vi.fn(),
}));

// Mock for sha256
vi.mock('js-sha256', () => ({
  sha256: {
    create: vi.fn(() => ({
      hex: vi.fn(() => 'mock-hash-value'),
      update: vi.fn(),
    })),
  },
}));

// Mock file-type module (dynamic import)
vi.mock('file-type', () => ({
  fileTypeFromBlob: vi.fn(),
}));

// jsdom's File does not expose the browser stream API used by the upload path.
beforeAll(() => {
  Object.defineProperty(File.prototype, 'stream', {
    configurable: true,
    value: function () {
      return new ReadableStream<Uint8Array>({
        type: 'bytes',
        start(controller) {
          const byteController = controller as ReadableByteStreamController;
          byteController.enqueue(new Uint8Array([1, 2, 3]));
          byteController.close();
        },
      });
    },
    writable: true,
  });
});

const mockSigned = {
  metadata: {
    date: '1',
    dirname: 'files/1',
    filename: 'signed.png',
    pathname: 'files/1/signed.png',
  },
  url: Promise.resolve('https://example.com/signed'),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(handleFileUploadError).mockReturnValue(false);
  vi.mocked(fileTypeFromBlob).mockResolvedValue(undefined);
  vi.mocked(getAudioDuration).mockResolvedValue(undefined);
  vi.mocked(getImageThumbhash).mockResolvedValue(undefined);
  vi.spyOn(uploadService, 'releaseUpload').mockResolvedValue();
  vi.spyOn(uploadService, 'signUpload').mockReturnValue(mockSigned);
  vi.spyOn(uploadService, 'releaseSignedUpload').mockResolvedValue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FileUploadAction', () => {
  describe('uploadBase64FileWithProgress', () => {
    it('should upload base64 image and return result with dimensions', async () => {
      const { result } = renderHook(() => useStore());

      const base64Data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA';
      const mockDimensions = { height: 100, ratio: 2, width: 200 };
      const mockMetadata = {
        date: '12345',
        dirname: '/test',
        filename: 'test.png',
        path: '/test/test.png',
      };
      const mockUploadResult = {
        fileType: 'image/png',
        hash: 'mock-hash',
        metadata: mockMetadata,
        size: 1024,
      };
      const mockFileResponse = {
        id: 'file-id-123',
        url: 'https://example.com/test.png',
      };

      // Mock dependencies
      vi.mocked(getImageDimensions).mockResolvedValue(mockDimensions);
      vi.mocked(getImageThumbhash).mockResolvedValue('HBkSHYSIeHiPiHh8eJd4eTN0EEQG');
      vi.spyOn(uploadService, 'uploadBase64ToS3').mockResolvedValue(mockUploadResult);
      vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

      const uploadResult = await act(async () => {
        return await result.current.uploadBase64FileWithProgress(base64Data, { type: 'message' });
      });

      expect(getImageDimensions).toHaveBeenCalledWith(base64Data);
      expect(getImageThumbhash).toHaveBeenCalledWith(base64Data);
      expect(uploadService.uploadBase64ToS3).toHaveBeenCalledWith(base64Data);
      expect(fileService.createFile).toHaveBeenCalledWith({
        fileType: mockUploadResult.fileType,
        hash: mockUploadResult.hash,
        metadata: {
          ...mockUploadResult.metadata,
          ...mockDimensions,
          thumbhash: 'HBkSHYSIeHiPiHh8eJd4eTN0EEQG',
        },
        name: mockMetadata.filename,
        ref: { type: 'message' },
        size: mockUploadResult.size,
        url: mockMetadata.path,
      });

      expect(uploadResult).toEqual({
        ...mockFileResponse,
        dimensions: mockDimensions,
        filename: mockMetadata.filename,
      });
    });

    it('should handle base64 upload without dimensions for non-image files', async () => {
      const { result } = renderHook(() => useStore());

      const base64Data = 'data:application/pdf;base64,JVBERi0xLjQK';
      const mockMetadata = {
        date: '12345',
        dirname: '/test',
        filename: 'test.pdf',
        path: '/test/test.pdf',
      };
      const mockUploadResult = {
        fileType: 'application/pdf',
        hash: 'mock-hash',
        metadata: mockMetadata,
        size: 2048,
      };
      const mockFileResponse = {
        id: 'file-id-456',
        url: 'https://example.com/test.pdf',
      };

      vi.mocked(getImageDimensions).mockResolvedValue(undefined);
      vi.spyOn(uploadService, 'uploadBase64ToS3').mockResolvedValue(mockUploadResult);
      vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

      const uploadResult = await act(async () => {
        return await result.current.uploadBase64FileWithProgress(base64Data, { type: 'message' });
      });

      expect(getImageDimensions).toHaveBeenCalledWith(base64Data);
      expect(uploadResult).toEqual({
        ...mockFileResponse,
        dimensions: undefined,
        filename: mockMetadata.filename,
      });
    });

    it('should handle errors during base64 upload', async () => {
      const { result } = renderHook(() => useStore());

      const base64Data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA';

      vi.mocked(getImageDimensions).mockResolvedValue(undefined);
      vi.spyOn(uploadService, 'uploadBase64ToS3').mockRejectedValue(new Error('Upload failed'));

      await expect(
        result.current.uploadBase64FileWithProgress(base64Data, { type: 'message' }),
      ).rejects.toThrow('Upload failed');
    });

    it('should delegate handled base64 upload errors to the business upload error handler', async () => {
      const { result } = renderHook(() => useStore());

      const base64Data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA';
      const mockMetadata = {
        date: '12345',
        dirname: '/test',
        filename: 'test.png',
        path: '/test/test.png',
      };

      vi.mocked(getImageDimensions).mockResolvedValue(undefined);
      vi.spyOn(uploadService, 'uploadBase64ToS3').mockResolvedValue({
        fileType: 'image/png',
        hash: 'mock-hash',
        metadata: mockMetadata,
        size: 1024,
      });
      const uploadError = new Error('business upload blocked');
      vi.spyOn(fileService, 'createFile').mockRejectedValue(uploadError);
      vi.mocked(handleFileUploadError).mockReturnValue(true);

      const uploadResult = await act(async () => {
        return await result.current.uploadBase64FileWithProgress(base64Data, { type: 'message' });
      });

      expect(uploadResult).toBeUndefined();
      expect(handleFileUploadError).toHaveBeenCalledWith(uploadError);
    });
  });

  describe('uploadWithProgress', () => {
    describe('file already exists (hash match)', () => {
      it('should skip upload when file exists and use existing metadata', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'test.png', { type: 'image/png' });
        const mockDimensions = { height: 100, ratio: 2, width: 200 };
        const mockExistingMetadata = {
          date: '12345',
          dirname: '/test',
          filename: 'existing.png',
          path: '/test/existing.png',
        };
        const mockCheckResult = {
          isExist: true,
          metadata: mockExistingMetadata,
          url: 'https://example.com/existing.png',
        };
        const mockFileResponse = {
          id: 'file-id-789',
          url: 'https://example.com/existing.png',
        };
        const onStatusUpdate = vi.fn();

        vi.mocked(getImageDimensions).mockResolvedValue(mockDimensions);
        vi.mocked(getImageThumbhash).mockResolvedValue('HBkSHYSIeHiPiHh8eJd4eTN0EEQG');
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);
        const uploadToS3Spy = vi.spyOn(uploadService, 'uploadFileToS3');

        const uploadResult = await act(async () => {
          return await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(fileService.checkFileHash).toHaveBeenCalledWith('mock-hash-value', undefined);
        expect(uploadToS3Spy).not.toHaveBeenCalled();
        // Signed while the hash was checked; the duplicate gives the reservation back.
        expect(uploadService.releaseSignedUpload).toHaveBeenCalledWith(mockSigned);
        expect(onStatusUpdate).toHaveBeenCalledWith({
          id: mockFile.name,
          type: 'updateFile',
          value: { status: 'processing', uploadState: { progress: 100, restTime: 0, speed: 0 } },
        });
        expect(fileService.createFile).toHaveBeenCalledWith(
          {
            fileType: mockFile.type,
            hash: 'mock-hash-value',
            metadata: {
              ...mockExistingMetadata,
              ...mockDimensions,
              thumbhash: 'HBkSHYSIeHiPiHh8eJd4eTN0EEQG',
            },
            name: mockFile.name,
            ref: { type: 'library' },
            size: mockFile.size,
            url: mockExistingMetadata.path, // Uses metadata.path when available
          },
          undefined,
          undefined,
        );
        expect(uploadResult).toEqual({
          ...mockFileResponse,
          dimensions: mockDimensions,
          filename: mockFile.name,
        });
      });

      it('should reuse the existing hash url when existing metadata is null', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'generated.png', { type: 'image/png' });
        const mockDimensions = { height: 100, ratio: 2, width: 200 };
        const mockCheckResult = {
          isExist: true,
          metadata: null,
          url: 'assets/generations/2026-06-19/W4ipNrmH.png',
        };
        const mockFileResponse = {
          id: 'file-id-generated',
          url: 'https://example.com/generated.png',
        };
        const onStatusUpdate = vi.fn();

        vi.mocked(getImageDimensions).mockResolvedValue(mockDimensions);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);
        const uploadToS3Spy = vi.spyOn(uploadService, 'uploadFileToS3');

        const uploadResult = await act(async () => {
          return await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(uploadToS3Spy).not.toHaveBeenCalled();
        expect(fileService.createFile).toHaveBeenCalledWith(
          {
            fileType: mockFile.type,
            hash: 'mock-hash-value',
            metadata: mockDimensions,
            name: mockFile.name,
            ref: { type: 'library' },
            size: mockFile.size,
            url: mockCheckResult.url,
          },
          undefined,
          undefined,
        );
        expect(uploadResult).toEqual({
          ...mockFileResponse,
          dimensions: mockDimensions,
          filename: mockFile.name,
        });
      });
    });

    describe('file does not exist (new upload)', () => {
      it('should upload new file successfully with progress callbacks', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'newfile.jpg', { type: 'image/jpeg' });
        const mockDimensions = { height: 150, ratio: 1.6667, width: 250 };
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'newfile.jpg',
          path: '/uploads/newfile.jpg',
        };
        const mockCheckResult = {
          isExist: false,
        };
        const mockUploadResult = {
          data: mockMetadata,
          success: true,
        };
        const mockFileResponse = {
          id: 'file-id-new',
          url: 'https://example.com/newfile.jpg',
        };
        const onStatusUpdate = vi.fn();

        vi.mocked(getImageDimensions).mockResolvedValue(mockDimensions);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        const uploadResult = await act(async () => {
          return await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(fileService.checkFileHash).toHaveBeenCalledWith('mock-hash-value', undefined);
        expect(uploadService.uploadFileToS3).toHaveBeenCalledWith(mockFile, {
          onNotSupported: expect.any(Function),
          onProgress: expect.any(Function),
          signed: mockSigned,
          skipCheckFileType: undefined,
        });
        // The upload owns the signed key now, so it is not released.
        expect(uploadService.releaseSignedUpload).not.toHaveBeenCalled();
        expect(fileService.createFile).toHaveBeenCalledWith(
          {
            fileType: mockFile.type,
            hash: 'mock-hash-value',
            metadata: { ...mockMetadata, ...mockDimensions },
            name: mockFile.name,
            ref: { type: 'library' },
            size: mockFile.size,
            url: mockMetadata.path,
          },
          undefined,
          undefined,
        );
        expect(onStatusUpdate).toHaveBeenCalledWith({
          id: mockFile.name,
          type: 'updateFile',
          value: {
            dimensions: mockDimensions,
            fileType: 'image/jpeg',
            fileUrl: mockFileResponse.url,
            id: mockFileResponse.id,
            status: 'success',
            uploadState: { progress: 100, restTime: 0, speed: 0 },
          },
        });
        expect(uploadResult).toEqual({
          ...mockFileResponse,
          dimensions: mockDimensions,
          filename: mockFile.name,
        });
      });

      it('persists voice-message duration and codec metadata with the binary upload', async () => {
        const { result } = renderHook(() => useStore());
        const mockFile = new File(['audio'], 'voice.webm', {
          type: 'audio/webm;codecs=opus',
        });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'voice.webm',
          path: '/uploads/voice.webm',
        };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue({ isExist: false });
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue({
          data: mockMetadata,
          success: true,
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue({
          id: 'voice-file-id',
          url: 'https://example.com/voice.webm',
        });

        await act(async () => {
          await result.current.uploadWithProgress({
            file: mockFile,
            fileMetadata: {
              codec: 'opus',
              durationMs: 1250,
              mimeType: mockFile.type,
            },
            ref: { type: 'library' },
          });
        });

        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            fileType: mockFile.type,
            metadata: {
              ...mockMetadata,
              codec: 'opus',
              durationMs: 1250,
              mimeType: mockFile.type,
            },
          }),
          undefined,
          undefined,
        );
      });

      it('should call onProgress callback during upload', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'progress.png', { type: 'image/png' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'progress.png',
          path: '/uploads/progress.png',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-progress', url: 'https://example.com/p.png' };
        const onStatusUpdate = vi.fn();

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);

        // Mock uploadFileToS3 to call onProgress
        vi.spyOn(uploadService, 'uploadFileToS3').mockImplementation(async (_, { onProgress }) => {
          onProgress?.('uploading', { progress: 50, restTime: 5, speed: 1024 });
          onProgress?.('success', { progress: 100, restTime: 0, speed: 2048 });
          return mockUploadResult;
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        await act(async () => {
          await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(onStatusUpdate).toHaveBeenCalledWith({
          id: mockFile.name,
          type: 'updateFile',
          value: { status: 'uploading', uploadState: { progress: 50, restTime: 5, speed: 1024 } },
        });
        expect(onStatusUpdate).toHaveBeenCalledWith({
          id: mockFile.name,
          type: 'updateFile',
          value: { status: 'processing', uploadState: { progress: 100, restTime: 0, speed: 2048 } },
        });
      });

      it('should handle upload failure and return undefined', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'fail.png', { type: 'image/png' });
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: {} as any, success: false };
        const onStatusUpdate = vi.fn();

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        const createFileSpy = vi.spyOn(fileService, 'createFile');

        const uploadResult = await act(async () => {
          return await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(uploadResult).toBeUndefined();
        expect(createFileSpy).not.toHaveBeenCalled();
      });

      it('should call onNotSupported when file type is not supported', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'unsupported.xyz', {
          type: 'application/xyz',
        });
        const mockCheckResult = { isExist: false };
        const onStatusUpdate = vi.fn();

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);

        // Mock uploadFileToS3 to call onNotSupported
        vi.spyOn(uploadService, 'uploadFileToS3').mockImplementation(
          async (_, { onNotSupported }) => {
            onNotSupported?.();
            return { data: {} as any, success: false };
          },
        );

        await act(async () => {
          await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(onStatusUpdate).toHaveBeenCalledWith({
          id: mockFile.name,
          type: 'removeFile',
        });
        expect(toast.info).toHaveBeenCalled();
      });
    });

    describe('file type detection', () => {
      it('should use file.type when available', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'typed.png', { type: 'image/png' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'typed.png',
          path: '/uploads/typed.png',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-typed', url: 'https://example.com/typed.png' };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            fileType: 'image/png',
          }),
          undefined,
          undefined,
        );
      });

      it('should correct image file type from the Blob when file.type is wrong', async () => {
        const { result } = renderHook(() => useStore());

        const pngBytes = new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
          0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
          0x15, 0xc4, 0x89,
        ]);
        const mockFile = new File([pngBytes], 'mislabelled.jpg', { type: 'image/jpeg' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'mislabelled.jpg',
          path: '/uploads/mislabelled.jpg',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = {
          id: 'file-id-mislabelled',
          url: 'https://example.com/mislabelled.jpg',
        };
        vi.mocked(fileTypeFromBlob).mockResolvedValue({ ext: 'png', mime: 'image/png' });
        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        const uploadSpy = vi
          .spyOn(uploadService, 'uploadFileToS3')
          .mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        const uploadedFile = uploadSpy.mock.calls[0]?.[0];

        expect(uploadedFile).toBeInstanceOf(File);
        expect(uploadedFile).not.toBe(mockFile);
        expect(uploadedFile?.name).toBe('mislabelled.jpg');
        expect(uploadedFile?.type).toBe('image/png');
        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            fileType: 'image/png',
            name: 'mislabelled.jpg',
          }),
          undefined,
          undefined,
        );
      });

      it('should detect file type from the Blob when file.type is empty', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'noType.png', { type: '' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'noType.png',
          path: '/uploads/noType.png',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-notype', url: 'https://example.com/noType.png' };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        vi.mocked(fileTypeFromBlob).mockResolvedValue({ ext: 'png', mime: 'image/png' });

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(fileTypeFromBlob).toHaveBeenCalledWith(mockFile);
        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            fileType: 'image/png',
          }),
          undefined,
          undefined,
        );
      });

      it('should default to text/plain when file type cannot be detected', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'unknown', { type: '' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'unknown',
          path: '/uploads/unknown',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-unknown', url: 'https://example.com/unknown' };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        vi.mocked(fileTypeFromBlob).mockResolvedValue(undefined);

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            fileType: 'text/plain',
          }),
          undefined,
          undefined,
        );
      });

      it('should backfill audio mime from extension when byte-sniffing reports video/mp4', async () => {
        const { result } = renderHook(() => useStore());

        // .m4a shares the ISO-BMFF container with mp4, so file-type may report video/mp4.
        const mockFile = new File(['test content'], 'voice.m4a', { type: '' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'voice.m4a',
          path: '/uploads/voice.m4a',
        };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue({ isExist: false });
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue({
          data: mockMetadata,
          success: true,
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue({
          id: 'file-id-m4a',
          url: 'https://example.com/voice.m4a',
        });

        vi.mocked(fileTypeFromBlob).mockResolvedValue({ ext: 'mp4', mime: 'video/mp4' });

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(getAudioDuration).toHaveBeenCalledWith(mockFile);
        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({ fileType: 'audio/mp4' }),
          undefined,
          undefined,
        );
      });

      it('should keep a correct audio mime reported by the browser', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'voice.m4a', { type: 'audio/x-m4a' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'voice.m4a',
          path: '/uploads/voice.m4a',
        };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue({ isExist: false });
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue({
          data: mockMetadata,
          success: true,
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue({
          id: 'file-id-m4a-2',
          url: 'https://example.com/voice.m4a',
        });

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({ fileType: 'audio/x-m4a' }),
          undefined,
          undefined,
        );
      });
    });

    describe('audio duration metadata', () => {
      it('should persist a locally measured audio duration in file metadata', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['audio data'], 'voice.webm', { type: 'audio/webm' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'voice.webm',
          path: '/uploads/voice.webm',
        };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.mocked(getAudioDuration).mockResolvedValue(2501);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue({ isExist: false });
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue({
          data: mockMetadata,
          success: true,
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue({
          id: 'file-id-audio',
          url: 'https://example.com/voice.webm',
        });

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(getAudioDuration).toHaveBeenCalledWith(mockFile);
        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: { ...mockMetadata, durationMs: 2501 },
          }),
          undefined,
          undefined,
        );
      });

      it('should not inspect or add duration metadata for non-audio files', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['text data'], 'notes.txt', { type: 'text/plain' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'notes.txt',
          path: '/uploads/notes.txt',
        };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue({ isExist: false });
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue({
          data: mockMetadata,
          success: true,
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue({
          id: 'file-id-text',
          url: 'https://example.com/notes.txt',
        });

        await act(async () => {
          await result.current.uploadWithProgress({ file: mockFile, ref: { type: 'library' } });
        });

        expect(getAudioDuration).not.toHaveBeenCalled();
        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({ metadata: mockMetadata }),
          undefined,
          undefined,
        );
      });
    });

    describe('knowledge base integration', () => {
      it('should pass knowledgeBaseId to createFile when provided', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'kb-file.txt', { type: 'text/plain' });
        const mockMetadata = {
          date: '12345',
          dirname: '/kb',
          filename: 'kb-file.txt',
          path: '/kb/kb-file.txt',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-kb', url: 'https://example.com/kb-file.txt' };
        const knowledgeBaseId = 'kb-123';

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        await act(async () => {
          await result.current.uploadWithProgress({
            file: mockFile,
            knowledgeBaseId,
            ref: { type: 'library' },
          });
        });

        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.objectContaining({
            name: mockFile.name,
          }),
          knowledgeBaseId,
          undefined,
        );
      });
    });

    describe('workspace scope', () => {
      it('runs every step in the pinned scope instead of the active one', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'channel.txt', { type: 'text/plain' });
        const mockMetadata = {
          date: '12345',
          dirname: '/files',
          filename: 'channel.txt',
          path: '/files/channel.txt',
        };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue({ isExist: false });
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue({
          data: mockMetadata,
          success: true,
        });
        vi.spyOn(fileService, 'createFile').mockResolvedValue({
          id: 'file-id',
          url: 'https://example.com/channel.txt',
        });

        await act(async () => {
          await result.current.uploadWithProgress({
            file: mockFile,
            workspaceId: 'ws-channel',
            ref: { type: 'library' },
          });
        });

        expect(fileService.checkFileHash).toHaveBeenCalledWith('mock-hash-value', 'ws-channel');
        expect(uploadService.uploadFileToS3).toHaveBeenCalledWith(
          mockFile,
          expect.objectContaining({ workspaceId: 'ws-channel' }),
        );
        expect(fileService.createFile).toHaveBeenCalledWith(
          expect.anything(),
          undefined,
          'ws-channel',
        );
      });
    });

    describe('skipCheckFileType option', () => {
      it('should pass skipCheckFileType to uploadFileToS3', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['test content'], 'skip.bin', {
          type: 'application/octet-stream',
        });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'skip.bin',
          path: '/uploads/skip.bin',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-skip', url: 'https://example.com/skip.bin' };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        await act(async () => {
          await result.current.uploadWithProgress({
            file: mockFile,
            skipCheckFileType: true,
            ref: { type: 'library' },
          });
        });

        expect(uploadService.uploadFileToS3).toHaveBeenCalledWith(
          mockFile,
          expect.objectContaining({
            skipCheckFileType: true,
          }),
        );
      });
    });

    describe('image dimensions handling', () => {
      it('should extract dimensions for image files', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['image data'], 'image.jpg', { type: 'image/jpeg' });
        const mockDimensions = { height: 300, ratio: 1.3333, width: 400 };
        const mockMetadata = {
          date: '12345',
          dirname: '/images',
          filename: 'image.jpg',
          path: '/images/image.jpg',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-img', url: 'https://example.com/image.jpg' };

        vi.mocked(getImageDimensions).mockResolvedValue(mockDimensions);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);
        const onStatusUpdate = vi.fn();

        const uploadResult = await act(async () => {
          return await result.current.uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(getImageDimensions).toHaveBeenCalledWith(mockFile);
        expect(uploadResult?.dimensions).toEqual(mockDimensions);
        expect(onStatusUpdate).toHaveBeenLastCalledWith({
          id: mockFile.name,
          type: 'updateFile',
          value: {
            dimensions: mockDimensions,
            fileType: 'image/jpeg',
            fileUrl: mockFileResponse.url,
            id: mockFileResponse.id,
            status: 'success',
            uploadState: { progress: 100, restTime: 0, speed: 0 },
          },
        });
      });

      it('should return undefined dimensions for non-image files', async () => {
        const { result } = renderHook(() => useStore());

        const mockFile = new File(['text data'], 'document.txt', { type: 'text/plain' });
        const mockMetadata = {
          date: '12345',
          dirname: '/docs',
          filename: 'document.txt',
          path: '/docs/document.txt',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };
        const mockFileResponse = { id: 'file-id-txt', url: 'https://example.com/document.txt' };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockResolvedValue(mockFileResponse);

        const uploadResult = await act(async () => {
          return await result.current.uploadWithProgress({
            file: mockFile,
            ref: { type: 'library' },
          });
        });

        expect(uploadResult?.dimensions).toBeUndefined();
      });
    });

    describe('error handling', () => {
      it('should delegate handled upload errors to the business upload error handler', async () => {
        const { uploadWithProgress } = useStore.getState();

        const mockFile = new File(['test content'], 'blocked.png', { type: 'image/png' });
        const mockCheckResult = { isExist: false };
        const onStatusUpdate = vi.fn();
        const uploadError = new Error('business upload blocked');

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockRejectedValue(uploadError);
        vi.mocked(handleFileUploadError).mockImplementation((_error, options) => {
          options?.onUploadBlocked?.({
            code: 'monthly_cap_reached',
            description: 'Storage cap reached',
          });
          return true;
        });

        const result = await act(async () => {
          return await uploadWithProgress({
            file: mockFile,
            onStatusUpdate,
            ref: { type: 'library' },
          });
        });

        expect(result).toBeUndefined();
        expect(onStatusUpdate).toHaveBeenCalledWith({
          id: mockFile.name,
          type: 'updateFile',
          value: {
            error: 'Storage cap reached',
            errorCode: 'monthly_cap_reached',
            status: 'error',
          },
        });
        expect(handleFileUploadError).toHaveBeenCalledWith(
          uploadError,
          expect.objectContaining({ onUploadBlocked: expect.any(Function) }),
        );
      });

      it('should handle checkFileHash errors', async () => {
        const { uploadWithProgress } = useStore.getState();

        const mockFile = new File(['test content'], 'error.png', { type: 'image/png' });

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockRejectedValue(new Error('Hash check failed'));

        await expect(
          uploadWithProgress({ file: mockFile, ref: { type: 'library' } }),
        ).rejects.toThrow('Hash check failed');
      });

      it('should handle uploadFileToS3 errors', async () => {
        const { uploadWithProgress } = useStore.getState();

        const mockFile = new File(['test content'], 'error.png', { type: 'image/png' });
        const mockCheckResult = { isExist: false };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockRejectedValue(new Error('Upload failed'));

        await expect(
          uploadWithProgress({ file: mockFile, ref: { type: 'library' } }),
        ).rejects.toThrow('Upload failed');
      });

      it('should handle createFile errors', async () => {
        const { uploadWithProgress } = useStore.getState();

        const mockFile = new File(['test content'], 'error.png', { type: 'image/png' });
        const mockMetadata = {
          date: '12345',
          dirname: '/uploads',
          filename: 'error.png',
          path: '/uploads/error.png',
        };
        const mockCheckResult = { isExist: false };
        const mockUploadResult = { data: mockMetadata, success: true };

        vi.mocked(getImageDimensions).mockResolvedValue(undefined);
        vi.spyOn(fileService, 'checkFileHash').mockResolvedValue(mockCheckResult);
        vi.spyOn(uploadService, 'uploadFileToS3').mockResolvedValue(mockUploadResult);
        vi.spyOn(fileService, 'createFile').mockRejectedValue(new Error('DB creation failed'));

        await expect(
          uploadWithProgress({ file: mockFile, ref: { type: 'library' } }),
        ).rejects.toThrow('DB creation failed');
      });
    });
  });
});
