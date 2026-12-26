import { renderHook } from '@testing-library/react';
import { type TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';

import useAddMenuItems from './useAddMenuItems';

const t = ((key: string) => key) as unknown as TFunction<'file'>;

describe('useAddMenuItems', () => {
  it('uses a plain text label and onClick handler for upload-file so no tabbable Upload wrapper steals initial menu focus', () => {
    const onOpenFileUpload = vi.fn();

    const { result } = renderHook(() =>
      useAddMenuItems({
        folderUploadInputId: 'folder-input-1',
        onCreateFolder: vi.fn(),
        onCreatePage: vi.fn(),
        onOpenFileUpload,
        onOpenNotionGuide: vi.fn(),
        t,
      }),
    );

    const uploadFileItem = result.current.find(
      (item) => item && 'key' in item && item.key === 'upload-file',
    );

    expect(uploadFileItem).toMatchObject({
      key: 'upload-file',
      label: 'header.actions.uploadFile',
      onClick: onOpenFileUpload,
    });
    expect(uploadFileItem).not.toHaveProperty('closeOnClick');
  });

  it('omits create-folder when showCreateFolder is false', () => {
    const { result } = renderHook(() =>
      useAddMenuItems({
        folderUploadInputId: 'folder-input-1',
        onCreateFolder: vi.fn(),
        onCreatePage: vi.fn(),
        onOpenFileUpload: vi.fn(),
        onOpenNotionGuide: vi.fn(),
        showCreateFolder: false,
        t,
      }),
    );

    const keys = result.current
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .map((item) => ('key' in item ? item.key : item.type));

    expect(keys).toEqual([
      'create-note',
      'divider',
      'upload-file',
      'upload-folder',
      'divider',
      'connect',
    ]);
  });
});
