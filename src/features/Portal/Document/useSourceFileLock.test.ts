import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSourceFileLock } from './useSourceFileLock';

const service = vi.hoisted(() => ({
  acquireDocumentLock: vi.fn(),
  getDocumentLock: vi.fn(),
  releaseDocumentLock: vi.fn(),
}));
const access = vi.hoisted(() => ({ canEditResource: true }));

vi.mock('@/services/document', () => ({ documentService: service }));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/features/ResourcePermission/useResourceAccess', () => ({
  useResourceAccess: () => access,
}));

const free = { expiresAt: null, holderId: null, lockedByOther: false, ownerId: null };
const options = { documentId: 'doc-1', isDirty: false, ownerId: 'page:me', shared: true };

describe('useSourceFileLock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    access.canEditResource = true;
    service.getDocumentLock.mockResolvedValue(free);
    service.acquireDocumentLock.mockResolvedValue(free);
    service.releaseDocumentLock.mockResolvedValue(undefined);
  });

  it('stays closed while another member edits the file, and names them', async () => {
    service.getDocumentLock.mockResolvedValue({ ...free, holderId: 'u-2', lockedByOther: true });
    const { result } = renderHook(() => useSourceFileLock(options));

    expect(result.current.editable).toBe(false);
    await waitFor(() => expect(result.current.holderId).toBe('u-2'));
    expect(result.current.editable).toBe(false);
  });

  it('opens a free file and takes the lock on the first change', async () => {
    const { rerender, result } = renderHook((props) => useSourceFileLock(props), {
      initialProps: options,
    });
    await waitFor(() => expect(result.current.editable).toBe(true));
    expect(service.acquireDocumentLock).not.toHaveBeenCalled();

    rerender({ ...options, isDirty: true });
    await waitFor(() =>
      expect(service.acquireDocumentLock).toHaveBeenCalledWith('doc-1', 'page:me'),
    );
  });

  it('stays closed for a member who may only view the file', () => {
    access.canEditResource = false;
    const { result } = renderHook(() => useSourceFileLock(options));

    expect(result.current.editable).toBe(false);
    expect(service.getDocumentLock).not.toHaveBeenCalled();
  });

  it('asks for no lock on a personal file or in a reading view', () => {
    const personal = renderHook(() => useSourceFileLock({ ...options, shared: false }));
    const reading = renderHook(() => useSourceFileLock({ ...options, readOnly: true }));

    expect(personal.result.current.editable).toBe(true);
    expect(reading.result.current.editable).toBe(false);
    expect(service.getDocumentLock).not.toHaveBeenCalled();
  });
});
