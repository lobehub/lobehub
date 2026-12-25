import type { SkillImportResult } from '@lobechat/types';

import type { TrpcClient } from '../api/client';
import { uploadFileBuffer } from '../utils/uploadLocalFile';
import { currentSkillMd, SKILL_MD, type SkillFiles, unzipSkill, zipSkill } from './package';

export interface RemoteSkill {
  id: string;
  name: string;
  version: number;
}

export interface RemotePackage extends RemoteSkill {
  files: SkillFiles;
}

export interface PublishOptions {
  baseVersion?: number;
  force?: boolean;
  id?: string;
  note?: string;
}

export type PublishResult = Pick<SkillImportResult, 'status'> & RemoteSkill;

/** The library side of a sync. */
export interface SkillLibrary {
  fetch: (id: string) => Promise<RemotePackage>;
  list: () => Promise<RemoteSkill[]>;
  publish: (
    skill: { files: SkillFiles; name: string },
    options: PublishOptions,
  ) => Promise<PublishResult>;
}

export const errorCode = (error: unknown): string | undefined =>
  (error as { data?: { code?: string } } | undefined)?.data?.code;

const OLD_SERVER = /No (?:procedure found|"(?:mutation|query)"-procedure)/;

/** A server older than this command answers with tRPC's own words, which say nothing to a user. */
const explainOldServer = (error: unknown): never => {
  if (error instanceof Error && OLD_SERVER.test(error.message))
    throw new Error('This server does not support syncing skills yet', { cause: error });
  throw error;
};

export const createSkillLibrary = (client: TrpcClient): SkillLibrary => ({
  fetch: async (id) => {
    const skill = await client.agentSkills.getPackage.query({ id }).catch(explainOldServer);
    let files: SkillFiles = new Map();
    if (skill.zipUrl) {
      const response = await fetch(skill.zipUrl);
      if (!response.ok)
        throw new Error(`Downloading the skill failed: ${response.status} ${response.statusText}`);
      files = unzipSkill(new Uint8Array(await response.arrayBuffer()));
    } else {
      for (const path of skill.resourcePaths) {
        const { content, encoding } = await client.agentSkills.readResource.query({ id, path });
        files.set(path, new Uint8Array(Buffer.from(content, encoding)));
      }
    }
    files.set(SKILL_MD, currentSkillMd(skill, files.get(SKILL_MD)));
    return { files, id: skill.id, name: skill.name, version: skill.version };
  },

  list: async () => {
    const { data } = await client.agentSkills.list.query({});
    return data.map(({ id, latestVersion, name }) => ({ id, name, version: latestVersion ?? 0 }));
  },

  publish: async ({ files, name }, options) => {
    const file = await uploadFileBuffer(
      client,
      { buffer: zipSkill(files), fileName: `${name}.zip`, fileType: 'application/zip' },
      { ref: { kind: 'skill', type: 'other' } },
    );
    const { skill, status } = await client.agentSkills.publishPackage
      .mutate({ ...options, zipFileId: file.id })
      .catch(explainOldServer);
    return { id: skill.id, name: skill.name, status, version: skill.latestVersion ?? 0 };
  },
});
