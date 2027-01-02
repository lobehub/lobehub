import type {
  CreateUserMemoryEntityParams,
  ListUserMemoryEntitiesParams,
  MergeUserMemoryEntitiesParams,
  UpdateUserMemoryEntityParams,
  UserMemoryEntityDetail,
  UserMemoryEntityNameKind,
  UserMemoryEntitySummary,
} from '@lobechat/types';
import useSWR, { useSWRConfig } from 'swr';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { invalidateGlossaryResolveCache } from '@/features/GlossaryPreview/useGlossaryResolve';
import { memoryEntityService } from '@/services/userMemory/entity';

const LIST_KEY_PREFIX = 'memoryGlossary:list';
const DETAIL_KEY_PREFIX = 'memoryGlossary:detail';

export interface GlossaryFilterState {
  aiGeneratedOnly: boolean;
  glossaryOnly: boolean;
  publicOnly: boolean;
  query: string;
}

export const useGlossaryList = (filters: GlossaryFilterState) => {
  const workspaceId = useActiveWorkspaceId() ?? 'personal';
  const params: ListUserMemoryEntitiesParams = {
    aiGeneratedOnly: filters.aiGeneratedOnly || undefined,
    glossaryOnly: filters.glossaryOnly || undefined,
    limit: 200,
    publicOnly: filters.publicOnly || undefined,
    query: filters.query.trim() || undefined,
  };

  const swr = useSWR([LIST_KEY_PREFIX, workspaceId, params] as const, ([, , p]) =>
    memoryEntityService.list(p),
  );

  return {
    data: swr.data,
    error: swr.error,
    isLoading: swr.isLoading,
    items: swr.data?.items ?? ([] as UserMemoryEntitySummary[]),
    mutate: swr.mutate,
    total: swr.data?.total ?? 0,
  };
};

export const useGlossaryDetail = (id: string | null) => {
  const workspaceId = useActiveWorkspaceId() ?? 'personal';
  const swr = useSWR(
    id ? ([DETAIL_KEY_PREFIX, workspaceId, id] as const) : null,
    ([, , entityId]) => memoryEntityService.getDetail(entityId),
  );

  return {
    detail: (swr.data ?? null) as UserMemoryEntityDetail | null,
    error: swr.error,
    isLoading: swr.isLoading,
    mutate: swr.mutate,
  };
};

export const useGlossaryActions = () => {
  const { mutate } = useSWRConfig();

  const revalidateAll = async (entityId?: string) => {
    invalidateGlossaryResolveCache();
    await mutate(
      (key) =>
        Array.isArray(key) &&
        (key[0] === LIST_KEY_PREFIX ||
          (key[0] === DETAIL_KEY_PREFIX && (!entityId || key[2] === entityId))),
    );
  };

  return {
    addName: async (entityId: string, name: string, kind: UserMemoryEntityNameKind) => {
      const result = await memoryEntityService.addName(entityId, name, kind);
      await revalidateAll(entityId);
      return result;
    },
    create: async (params: CreateUserMemoryEntityParams) => {
      const created = await memoryEntityService.create(params);
      await revalidateAll(created.id);
      return created;
    },
    merge: async (params: MergeUserMemoryEntitiesParams) => {
      const merged = await memoryEntityService.merge(params);
      await revalidateAll();
      return merged;
    },
    reject: async (id: string) => {
      const updated = await memoryEntityService.setState(id, 'rejected', {
        reason: 'Removed by user',
      });
      await revalidateAll(id);
      return updated;
    },
    remove: async (id: string) => {
      const result = await memoryEntityService.delete(id);
      await revalidateAll();
      return result;
    },
    removeName: async (entityId: string, nameId: string) => {
      const result = await memoryEntityService.removeName(entityId, nameId);
      await revalidateAll(entityId);
      return result;
    },
    update: async (id: string, data: UpdateUserMemoryEntityParams) => {
      const updated = await memoryEntityService.update(id, data);
      await revalidateAll(id);
      return updated;
    },
    updateNameKind: async (entityId: string, nameId: string, kind: UserMemoryEntityNameKind) => {
      const updated = await memoryEntityService.updateNameKind(entityId, nameId, kind);
      await revalidateAll(entityId);
      return updated;
    },
    verify: async (id: string) => {
      const verified = await memoryEntityService.verify(id);
      await revalidateAll(id);
      return verified;
    },
  };
};
