import type {
  CreateUserMemoryEntityParams,
  ListUserMemoryEntitiesParams,
  MergeUserMemoryEntitiesParams,
  ResolveUserMemoryEntityNamesParams,
  SuggestUserMemoryEntitiesParams,
  UpdateUserMemoryEntityParams,
  UserMemoryEdgeRelation,
  UserMemoryEntityNameKind,
  UserMemoryState,
} from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

class MemoryEntityService {
  list = async (params?: ListUserMemoryEntitiesParams) => {
    return lambdaClient.userMemory.entity.list.query(params);
  };

  getDetail = async (id: string) => {
    return lambdaClient.userMemory.entity.getDetail.query({ id });
  };

  create = async (params: CreateUserMemoryEntityParams) => {
    return lambdaClient.userMemory.entity.create.mutate(params);
  };

  update = async (id: string, data: UpdateUserMemoryEntityParams) => {
    return lambdaClient.userMemory.entity.update.mutate({ data, id });
  };

  delete = async (id: string, reason?: string) => {
    return lambdaClient.userMemory.entity.delete.mutate({ id, reason });
  };

  setState = async (
    id: string,
    state: UserMemoryState,
    options?: { enableGlossary?: boolean; reason?: string },
  ) => {
    return lambdaClient.userMemory.entity.setState.mutate({
      enableGlossary: options?.enableGlossary,
      id,
      reason: options?.reason,
      state,
    });
  };

  verify = async (id: string, options?: { enableGlossary?: boolean; reason?: string }) => {
    return lambdaClient.userMemory.entity.verify.mutate({
      enableGlossary: options?.enableGlossary,
      id,
      reason: options?.reason,
    });
  };

  addName = async (
    entityId: string,
    name: string,
    kind?: UserMemoryEntityNameKind,
    reason?: string,
  ) => {
    return lambdaClient.userMemory.entity.addName.mutate({ entityId, kind, name, reason });
  };

  updateNameKind = async (
    entityId: string,
    nameId: string,
    kind: UserMemoryEntityNameKind,
    reason?: string,
  ) => {
    return lambdaClient.userMemory.entity.updateNameKind.mutate({
      entityId,
      kind,
      nameId,
      reason,
    });
  };

  removeName = async (entityId: string, nameId: string, reason?: string) => {
    return lambdaClient.userMemory.entity.removeName.mutate({ entityId, nameId, reason });
  };

  merge = async (params: MergeUserMemoryEntitiesParams) => {
    return lambdaClient.userMemory.entity.merge.mutate(params);
  };

  markDistinct = async (entityAId: string, entityBId: string, reason?: string) => {
    return lambdaClient.userMemory.entity.markDistinct.mutate({ entityAId, entityBId, reason });
  };

  link = async (
    sourceEntityId: string,
    targetEntityId: string,
    relation: UserMemoryEdgeRelation,
    reason?: string,
  ) => {
    return lambdaClient.userMemory.entity.link.mutate({
      reason,
      relation,
      sourceEntityId,
      targetEntityId,
    });
  };

  unlink = async (edgeId: string) => {
    return lambdaClient.userMemory.entity.unlink.mutate({ edgeId });
  };

  suggest = async (params: SuggestUserMemoryEntitiesParams) => {
    return lambdaClient.userMemory.entity.suggest.query(params);
  };

  resolveNames = async (params: ResolveUserMemoryEntityNamesParams) => {
    return lambdaClient.userMemory.entity.resolveNames.query(params);
  };
}

export const memoryEntityService = new MemoryEntityService();
