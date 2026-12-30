import { describe, expect, it } from 'vitest';

import {
  audioMimeFromExtension,
  filterSupportedChatUploadFiles,
  isSupportedChatImageFile,
  isSupportedChatUploadFile,
} from './uploadGuard';

describe('isSupportedChatImageFile', () => {
  it('accepts supported raster vision image formats by mime or extension', () => {
    expect(isSupportedChatImageFile(new File(['x'], 'shot.png', { type: 'image/png' }))).toBe(true);
    expect(isSupportedChatImageFile(new File(['x'], 'photo.jpg', { type: 'image/jpeg' }))).toBe(
      true,
    );
    expect(isSupportedChatImageFile(new File(['x'], 'anim.gif', { type: 'image/gif' }))).toBe(true);
    expect(isSupportedChatImageFile(new File(['x'], 'mock.webp', { type: 'image/webp' }))).toBe(
      true,
    );
    expect(isSupportedChatImageFile(new File(['x'], 'empty-mime.PNG', { type: '' }))).toBe(true);
  });

  it('rejects vector, unsupported image, and non-image files', () => {
    expect(
      isSupportedChatImageFile(new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' })),
    ).toBe(false);
    expect(isSupportedChatImageFile(new File(['x'], 'photo.heic', { type: 'image/heic' }))).toBe(
      false,
    );
    expect(
      isSupportedChatImageFile(new File(['pdf'], 'report.pdf', { type: 'application/pdf' })),
    ).toBe(false);
    expect(isSupportedChatImageFile(new File(['hi'], 'notes.txt', { type: 'text/plain' }))).toBe(
      false,
    );
  });
});

describe('isSupportedChatUploadFile', () => {
  it('accepts supported chat image formats', () => {
    expect(isSupportedChatUploadFile(new File(['image'], 'image.png', { type: 'image/png' }))).toBe(
      true,
    );
    expect(
      isSupportedChatUploadFile(new File(['image'], 'image.webp', { type: 'image/webp' })),
    ).toBe(true);
  });

  it('rejects unsupported image formats before upload', () => {
    expect(
      isSupportedChatUploadFile(new File(['<svg />'], 'icon.svg', { type: 'image/svg+xml' })),
    ).toBe(false);
    expect(
      isSupportedChatUploadFile(new File(['image'], 'photo.heic', { type: 'image/heic' })),
    ).toBe(false);
  });

  it('accepts supported document formats', () => {
    expect(
      isSupportedChatUploadFile(
        new File(['document'], 'document.pdf', { type: 'application/pdf' }),
      ),
    ).toBe(true);
    expect(
      isSupportedChatUploadFile(new File(['{}'], 'data.json', { type: 'application/json' })),
    ).toBe(true);
  });

  it('accepts Verilog / SystemVerilog source files regardless of detected mime', () => {
    // Browsers report an empty or octet-stream mime for .v/.sv — the extension
    // whitelist must still admit them.
    expect(
      isSupportedChatUploadFile(new File(['module m(); endmodule'], 'adder.v', { type: '' })),
    ).toBe(true);
    expect(
      isSupportedChatUploadFile(
        new File(['module m(); endmodule'], 'adder.v', { type: 'application/octet-stream' }),
      ),
    ).toBe(true);
    expect(
      isSupportedChatUploadFile(new File(['package p; endpackage'], 'top.sv', { type: '' })),
    ).toBe(true);
    expect(
      isSupportedChatUploadFile(
        new File(['package p; endpackage'], 'top.sv', { type: 'text/plain' }),
      ),
    ).toBe(true);
    // Case-insensitive extension matching
    expect(isSupportedChatUploadFile(new File(['x'], 'UPPER.V', { type: '' }))).toBe(true);
    expect(isSupportedChatUploadFile(new File(['x'], 'UPPER.SV', { type: '' }))).toBe(true);
  });

  it('rejects unsupported archive formats before upload', () => {
    expect(
      isSupportedChatUploadFile(new File(['zip'], 'archive.zip', { type: 'application/zip' })),
    ).toBe(false);
  });

  it('accepts audio formats (model-level gating happens in the upload UI)', () => {
    expect(isSupportedChatUploadFile(new File(['a'], 'voice.mp3', { type: 'audio/mpeg' }))).toBe(
      true,
    );
    // .m4a often reports a non-audio or empty mime — fall back to the extension.
    expect(isSupportedChatUploadFile(new File(['a'], 'voice.m4a', { type: '' }))).toBe(true);
    expect(isSupportedChatUploadFile(new File(['a'], 'voice.wav', { type: 'audio/wav' }))).toBe(
      true,
    );
  });
});

describe('audioMimeFromExtension', () => {
  it('maps known audio extensions to a canonical audio mime', () => {
    expect(audioMimeFromExtension('voice.m4a')).toBe('audio/mp4');
    expect(audioMimeFromExtension('song.mp3')).toBe('audio/mpeg');
    expect(audioMimeFromExtension('clip.WAV')).toBe('audio/wav');
    expect(audioMimeFromExtension('note.opus')).toBe('audio/opus');
  });

  it('returns undefined for non-audio extensions', () => {
    expect(audioMimeFromExtension('movie.mp4')).toBeUndefined();
    expect(audioMimeFromExtension('doc.pdf')).toBeUndefined();
    expect(audioMimeFromExtension('noext')).toBeUndefined();
  });
});

describe('filterSupportedChatUploadFiles', () => {
  it('splits supported and unsupported files by default', () => {
    const png = new File(['image'], 'image.png', { type: 'image/png' });
    const zip = new File(['zip'], 'archive.zip', { type: 'application/zip' });

    const { supportedFiles, unsupportedFiles } = filterSupportedChatUploadFiles([png, zip]);

    expect(supportedFiles).toEqual([png]);
    expect(unsupportedFiles).toEqual([zip]);
  });
});
