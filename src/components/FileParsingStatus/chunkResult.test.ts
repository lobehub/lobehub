import { describe, expect, it } from 'vitest';

import { AsyncTaskErrorType, AsyncTaskStatus } from '@/types/asyncTask';

import { getEmptyChunkState, isZeroChunkResult } from './chunkResult';

// https://github.com/lobehub/lobehub/issues/18051
describe('isZeroChunkResult', () => {
  it('treats a finished chunking task with zero chunks as an empty result', () => {
    expect(isZeroChunkResult({ chunkCount: 0, chunkingStatus: AsyncTaskStatus.Success })).toBe(
      true,
    );
  });

  it('treats the chunking task NoChunkError as an empty result', () => {
    expect(
      isZeroChunkResult({
        chunkCount: null,
        chunkingError: {
          body: { detail: 'No chunk found' },
          name: AsyncTaskErrorType.NoChunkError,
        },
        chunkingStatus: AsyncTaskStatus.Error,
      }),
    ).toBe(true);
  });

  it('keeps a file that was never parsed apart from an empty result', () => {
    expect(isZeroChunkResult({ chunkCount: null, chunkingStatus: null })).toBe(false);
    expect(isZeroChunkResult({ chunkCount: 0, chunkingStatus: undefined })).toBe(false);
  });

  it('does not flag real counts, running tasks or other failures', () => {
    expect(isZeroChunkResult({ chunkCount: 178, chunkingStatus: AsyncTaskStatus.Success })).toBe(
      false,
    );
    expect(isZeroChunkResult({ chunkCount: 0, chunkingStatus: AsyncTaskStatus.Processing })).toBe(
      false,
    );
    expect(
      isZeroChunkResult({
        chunkingError: { body: 'timeout', name: AsyncTaskErrorType.Timeout },
        chunkingStatus: AsyncTaskStatus.Error,
      }),
    ).toBe(false);
  });
});

// https://github.com/lobehub/lobehub/issues/18051
describe('getEmptyChunkState', () => {
  it('says "not parsed" when no chunking task ever ran', () => {
    expect(getEmptyChunkState({ chunkCount: null, chunkingStatus: null })).toBe('notParsed');
    expect(getEmptyChunkState({})).toBe('notParsed');
  });

  it('says "zero chunks" for a finished parse that produced none', () => {
    expect(getEmptyChunkState({ chunkCount: 0, chunkingStatus: AsyncTaskStatus.Success })).toBe(
      'zeroChunk',
    );
    expect(
      getEmptyChunkState({
        chunkingError: { body: 'No chunk found', name: AsyncTaskErrorType.NoChunkError },
        chunkingStatus: AsyncTaskStatus.Error,
      }),
    ).toBe('zeroChunk');
  });

  it('keeps the generic label while a parse runs or after another failure', () => {
    expect(getEmptyChunkState({ chunkingStatus: AsyncTaskStatus.Processing })).toBe('noChunk');
    expect(
      getEmptyChunkState({
        chunkingError: { body: 'timeout', name: AsyncTaskErrorType.Timeout },
        chunkingStatus: AsyncTaskStatus.Error,
      }),
    ).toBe('noChunk');
  });
});
