import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App as AppCore } from '../../App';
import { APPLIED_STORE_MIGRATIONS_KEY, getStoreMigrations, runStoreMigrations } from '../migration';
import { StoreManager } from '../StoreManager';

// Use vi.hoisted to define mocks before hoisting
const { mockStoreInstance, mockMakeSureDirExist, MockStore } = vi.hoisted(() => {
  const mockStoreInstance = {
    clear: vi.fn(),
    delete: vi.fn(),
    get: vi.fn().mockImplementation((key: string, defaultValue?: any) => {
      if (key === 'storagePath') return '/mock/storage/path';
      return defaultValue;
    }),
    has: vi.fn().mockReturnValue(false),
    openInEditor: vi.fn().mockResolvedValue(undefined),
    set: vi.fn(),
  };

  const MockStore = vi.fn(function () {
    return mockStoreInstance;
  });

  return {
    MockStore,
    mockMakeSureDirExist: vi.fn(),
    mockStoreInstance,
  };
});

// Mock electron-store
vi.mock('electron-store', () => ({
  default: MockStore,
}));

// Mock file-system utils
vi.mock('@/utils/file-system', () => ({
  makeSureDirExist: mockMakeSureDirExist,
}));

vi.mock('@/modules/updater/configs', () => ({
  coerceStoredUpdateChannel: (channel?: string | null) =>
    channel === 'canary' ? 'canary' : 'stable',
}));

// Mock store constants
vi.mock('@/const/store', () => ({
  STORE_DEFAULTS: {
    locale: 'auto',
    storagePath: '/default/storage/path',
  },
  STORE_NAME: 'test-config',
}));

describe('StoreManager', () => {
  let mockAppCore: AppCore;

  beforeEach(() => {
    vi.clearAllMocks();

    // Reset store mock behaviors
    mockStoreInstance.get.mockImplementation((key: string, defaultValue?: any) => {
      if (key === 'storagePath') return '/mock/storage/path';
      return defaultValue;
    });
    mockStoreInstance.has.mockReturnValue(false);

    // Create mock App core
    mockAppCore = {} as unknown as AppCore;

    new StoreManager(mockAppCore);
  });

  describe('constructor', () => {
    it('should create electron-store with correct options', () => {
      expect(MockStore).toHaveBeenCalledWith(
        expect.objectContaining({
          defaults: {
            locale: 'auto',
            storagePath: '/default/storage/path',
          },
          name: 'test-config',
        }),
      );
    });

    it('should ensure storage directory exists', () => {
      expect(mockMakeSureDirExist).toHaveBeenCalledWith('/mock/storage/path');
    });

    it('should migrate legacy nightly channel and record applied migration ids', () => {
      const store = {
        get: vi.fn((key: string) => {
          if (key === APPLIED_STORE_MIGRATIONS_KEY) return undefined;
          if (key === 'updateChannel') return 'nightly';
        }),
        set: vi.fn(),
      } as any;

      runStoreMigrations(store);

      expect(store.set).toHaveBeenCalledWith('updateChannel', 'stable');
      expect(store.set).toHaveBeenCalledWith(APPLIED_STORE_MIGRATIONS_KEY, [
        getStoreMigrations()[0].id,
      ]);
    });

    it('should skip already applied migrations', () => {
      const appliedMigrationId = getStoreMigrations()[0].id;
      const store = {
        get: vi.fn((key: string) => {
          if (key === APPLIED_STORE_MIGRATIONS_KEY) return [appliedMigrationId];
          if (key === 'updateChannel') return 'nightly';
        }),
        set: vi.fn(),
      } as any;

      runStoreMigrations(store);

      expect(store.set).not.toHaveBeenCalled();
    });
  });
});
