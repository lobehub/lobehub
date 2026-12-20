import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { userService } from '@/services/user';
import { useUserStore } from '@/store/user';
import { readUserDisplaySnapshot, writeUserDisplaySnapshot } from '@/store/user/displaySnapshot';
import { type UserGuide } from '@/types/user';

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createPreferenceSlice', () => {
  describe('updateGuideState', () => {
    it('should update guide state', async () => {
      vi.spyOn(userService, 'updatePreference').mockResolvedValue(undefined);

      const { result } = renderHook(() => useUserStore());
      const guide: UserGuide = { topic: true };

      await act(async () => {
        await result.current.updateGuideState(guide);
      });

      expect(result.current.preference.guide!.topic).toBeTruthy();
    });
  });

  describe('updateLab', () => {
    it('restores the previous visibility on failure unless a newer preference has replaced it', async () => {
      const prior = useUserStore.getState().preference;
      const save = vi
        .spyOn(userService, 'updatePreference')
        .mockRejectedValueOnce(new Error('denied'));
      await expect(
        useUserStore.getState().updateLab({ showHarnessSettings: true }),
      ).rejects.toThrow('denied');
      expect(useUserStore.getState().preference).toEqual(prior);
      const late = Promise.withResolvers<void>();
      save.mockReturnValueOnce(late.promise);
      const pending = useUserStore.getState().updateLab({ showHarnessSettings: true });
      const latest = {
        ...prior,
        lab: { ...prior.lab, enableProjects: true, showHarnessSettings: false },
      };
      useUserStore.setState({ preference: latest });
      late.reject(new Error('late'));
      await expect(pending).rejects.toThrow('late');
      expect(useUserStore.getState().preference).toEqual(latest);
    });

    it('preserves other saved preferences when updating a lab', async () => {
      const updatePreferenceSpy = vi
        .spyOn(userService, 'updatePreference')
        .mockResolvedValue(undefined as any);

      act(() => {
        useUserStore.setState({
          preference: {
            ...useUserStore.getState().preference,
            lab: { enableTopicAcceptance: true },
          },
        });
      });

      await act(async () => {
        await useUserStore.getState().updateLab({ enableProjects: false });
      });

      expect(useUserStore.getState().preference.lab).toMatchObject({
        enableProjects: false,
        enableTopicAcceptance: true,
      });
      expect(updatePreferenceSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          lab: expect.objectContaining({ enableProjects: false, enableTopicAcceptance: true }),
        }),
      );
    });
  });

  describe('updatePreference', () => {
    it('should update preference', async () => {
      vi.spyOn(userService, 'updatePreference').mockResolvedValue(undefined);

      const { result } = renderHook(() => useUserStore());

      await act(async () => {
        await result.current.updatePreference({ hideSyncAlert: true });
      });

      expect(result.current.preference.hideSyncAlert).toEqual(true);
    });

    it('persists the preference after the server update succeeds', async () => {
      const updatePreferenceSpy = vi
        .spyOn(userService, 'updatePreference')
        .mockResolvedValue(undefined as any);

      act(() => {
        useUserStore.setState({ user: { avatar: 'avatar-a', id: 'user-a' } as any });
      });

      await act(async () => {
        await useUserStore.getState().updatePreference({
          lab: { enableProjects: true },
        });
      });

      expect(updatePreferenceSpy).toHaveBeenCalled();
      expect(readUserDisplaySnapshot('user-a')).toEqual({
        preference: expect.objectContaining({
          lab: expect.objectContaining({ enableProjects: true }),
        }),
      });
    });

    it('does not persist a failed preference update', async () => {
      vi.spyOn(userService, 'updatePreference').mockRejectedValue(new Error('update failed'));

      act(() => {
        useUserStore.setState({ user: { avatar: 'avatar-a', id: 'user-a' } as any });
      });

      await expect(
        useUserStore.getState().updatePreference({ lab: { enableProjects: true } }),
      ).rejects.toThrow('update failed');
      expect(readUserDisplaySnapshot('user-a')).toBeUndefined();
    });

    it('persists under the user id captured before an update can switch accounts', async () => {
      let resolveUpdate: (() => void) | undefined;
      const updatePreferenceSpy = vi.spyOn(userService, 'updatePreference').mockImplementation(
        () =>
          new Promise<Awaited<ReturnType<typeof userService.updatePreference>>>((resolve) => {
            resolveUpdate = () => resolve(undefined);
          }),
      );

      act(() => {
        useUserStore.setState({ user: { avatar: 'avatar-a', id: 'user-a' } });
      });

      let updatePromise: Promise<void> | undefined;
      act(() => {
        updatePromise = useUserStore.getState().updatePreference({ lab: { enableProjects: true } });
      });
      writeUserDisplaySnapshot('user-a', { avatar: 'updated-avatar' });

      act(() => {
        useUserStore.setState({ user: { avatar: 'avatar-b', id: 'user-b' } });
      });

      expect(resolveUpdate).toBeDefined();
      await act(async () => {
        resolveUpdate?.();
        await updatePromise;
      });

      expect(updatePreferenceSpy).toHaveBeenCalled();
      expect(readUserDisplaySnapshot('user-a')).toEqual({
        avatar: 'updated-avatar',
        preference: expect.objectContaining({
          lab: expect.objectContaining({ enableProjects: true }),
        }),
      });
      expect(readUserDisplaySnapshot('user-b')).toBeUndefined();
    });
  });

  describe('setFavoriteModel', () => {
    const sonnet = { model: 'claude-sonnet-5-5', provider: 'lobehub' };
    const luna = { model: 'gpt-6-luna', provider: 'openai' };

    beforeEach(() => {
      act(() => {
        useUserStore.setState({ preference: { favoriteModels: [luna] } });
      });
    });

    it('stars at once, then keeps the stored list the server returns', async () => {
      let resolve!: (value: (typeof sonnet)[]) => void;
      vi.spyOn(userService, 'setFavoriteModel').mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );

      let pending!: Promise<void>;
      act(() => {
        pending = useUserStore.getState().setFavoriteModel(sonnet, true);
      });
      expect(useUserStore.getState().preference.favoriteModels).toEqual([sonnet, luna]);

      await act(async () => {
        resolve([sonnet]);
        await pending;
      });
      expect(useUserStore.getState().preference.favoriteModels).toEqual([sonnet]);
    });

    it('sends quick toggles one at a time, in click order, and keeps the last one', async () => {
      const resolvers: Array<(value: (typeof sonnet)[]) => void> = [];
      const spy = vi.spyOn(userService, 'setFavoriteModel').mockImplementation(
        () =>
          new Promise((r) => {
            resolvers.push(r);
          }),
      );

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = useUserStore.getState().setFavoriteModel(sonnet, true);
        second = useUserStore.getState().setFavoriteModel(sonnet, false);
      });
      await act(async () => {});
      // The unstar waits for the star, so the server cannot commit them in reverse.
      expect(spy).toHaveBeenCalledTimes(1);
      expect(useUserStore.getState().preference.favoriteModels).toEqual([luna]);

      await act(async () => {
        resolvers[0]([sonnet, luna]);
        await first;
      });
      // The newer toggle is still on its way, so the older response does not bring the star back.
      expect(useUserStore.getState().preference.favoriteModels).toEqual([luna]);
      expect(spy).toHaveBeenNthCalledWith(2, sonnet, false);

      await act(async () => {
        resolvers[1]([luna]);
        await second;
      });
      expect(useUserStore.getState().preference.favoriteModels).toEqual([luna]);
    });

    it('still sends a queued toggle after the one before it fails', async () => {
      const spy = vi
        .spyOn(userService, 'setFavoriteModel')
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce([sonnet, luna]);

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = useUserStore.getState().setFavoriteModel(luna, false);
        second = useUserStore.getState().setFavoriteModel(sonnet, true);
      });
      await act(async () => {
        await expect(first).rejects.toThrow('offline');
        await second;
      });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(useUserStore.getState().preference.favoriteModels).toEqual([sonnet, luna]);
    });

    it('restores the stored list when every queued toggle fails', async () => {
      vi.spyOn(userService, 'setFavoriteModel').mockRejectedValue(new Error('offline'));

      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = useUserStore.getState().setFavoriteModel(luna, false);
        second = useUserStore.getState().setFavoriteModel(sonnet, true);
      });
      expect(useUserStore.getState().preference.favoriteModels).toEqual([sonnet]);

      await act(async () => {
        await expect(first).rejects.toThrow('offline');
        await expect(second).rejects.toThrow('offline');
      });
      expect(useUserStore.getState().preference.favoriteModels).toEqual([luna]);
    });

    it('takes the star back and rethrows when the write fails', async () => {
      vi.spyOn(userService, 'setFavoriteModel').mockRejectedValue(new Error('offline'));

      await act(async () => {
        await expect(useUserStore.getState().setFavoriteModel(sonnet, true)).rejects.toThrow(
          'offline',
        );
      });
      expect(useUserStore.getState().preference.favoriteModels).toEqual([luna]);
    });
  });
});
