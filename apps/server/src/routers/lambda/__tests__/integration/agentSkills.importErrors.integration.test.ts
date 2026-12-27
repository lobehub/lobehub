// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillsRouter } from '../../agentSkills';
import { cleanupTestUser, createTestContext, createTestUser } from './setup';

/**
 * A skill package the caller (or the market) supplies that cannot be read is a
 * client-facing outcome, not a server fault. These tests run the real
 * SkillParser behind the procedures and assert the tRPC code.
 */

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const { mockDownloadFileToLocal, mockSsrfSafeFetch } = vi.hoisted(() => ({
  mockDownloadFileToLocal: vi.fn(),
  mockSsrfSafeFetch: vi.fn(),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { downloadFileToLocal: mockDownloadFileToLocal };
  }),
}));

vi.mock('@/server/services/skill/resource', () => ({
  SkillResourceService: vi.fn().mockImplementation(function () {
    return { storeResources: vi.fn().mockResolvedValue({}) };
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn().mockImplementation(function () {
    return {
      getSkillDownloadUrl: (identifier: string) =>
        `https://market.lobehub.com/api/v1/skills/${identifier}/download`,
    };
  }),
}));

vi.mock('@lobechat/ssrf-safe-fetch', () => ({ ssrfSafeFetch: mockSsrfSafeFetch }));

const zipResponse = (bytes: Uint8Array) => ({
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  headers: { get: (key: string) => (key === 'content-type' ? 'application/zip' : null) },
  ok: true,
  status: 200,
  statusText: 'OK',
});

describe('agentSkills import procedures: unreadable skill packages', () => {
  let userId: string;
  let tempDir: string;

  beforeEach(async () => {
    testDB = await getTestDB();
    userId = await createTestUser(testDB);
    tempDir = await mkdtemp(path.join(tmpdir(), 'skill-import-errors-'));
    mockDownloadFileToLocal.mockReset();
    mockSsrfSafeFetch.mockReset();
  });

  afterEach(async () => {
    await cleanupTestUser(testDB, userId);
    await rm(tempDir, { force: true, recursive: true });
  });

  const uploadedFile = async (bytes: Uint8Array) => {
    const filePath = path.join(tempDir, 'upload.zip');
    await writeFile(filePath, bytes);
    mockDownloadFileToLocal.mockResolvedValue({ cleanup: vi.fn(), filePath });
  };

  describe('importFromZip', () => {
    it('answers BAD_REQUEST for an upload that is not a ZIP', async () => {
      await uploadedFile(strToU8('this is not a zip archive'));
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(caller.importFromZip({ zipFileId: 'file-1' })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'Failed to unzip buffer',
      });
    });

    it('answers UNPROCESSABLE_CONTENT naming the field for an invalid SKILL.md', async () => {
      await uploadedFile(zipSync({ 'SKILL.md': strToU8('---\ndescription: no name\n---\n# x') }));
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(caller.importFromZip({ zipFileId: 'file-1' })).rejects.toMatchObject({
        code: 'UNPROCESSABLE_CONTENT',
        message: 'Invalid skill manifest: name: Invalid input: expected string, received undefined',
      });
    });

    it('keeps a storage download failure a 500', async () => {
      mockDownloadFileToLocal.mockRejectedValue(new Error('S3 unavailable'));
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(caller.importFromZip({ zipFileId: 'file-1' })).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
      });
    });
  });

  describe('importFromMarket', () => {
    it('answers UNPROCESSABLE_CONTENT naming the missing field of the market SKILL.md', async () => {
      // The market download URL ends in `/download`, so the package is read as a ZIP.
      mockSsrfSafeFetch.mockResolvedValue(
        zipResponse(zipSync({ 'SKILL.md': strToU8('---\nname: market-skill\n---\n# Market') })),
      );
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(caller.importFromMarket({ identifier: 'owner.repo' })).rejects.toMatchObject({
        code: 'UNPROCESSABLE_CONTENT',
        message:
          'Invalid skill manifest: description: Invalid input: expected string, received undefined',
      });
    });

    it('answers BAD_REQUEST when the market package is not a ZIP', async () => {
      mockSsrfSafeFetch.mockResolvedValue(zipResponse(strToU8('not a zip')));
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(caller.importFromMarket({ identifier: 'owner.repo' })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'Failed to unzip buffer',
      });
    });
  });

  describe('importFromUrl', () => {
    it('answers BAD_REQUEST when the ZIP has no SKILL.md', async () => {
      mockSsrfSafeFetch.mockResolvedValue(zipResponse(zipSync({ 'README.md': strToU8('# hi') })));
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(
        caller.importFromUrl({ url: 'https://example.com/skill.zip' }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'SKILL.md not found in zip package',
      });
    });

    it('keeps a network failure while fetching the URL a 500', async () => {
      mockSsrfSafeFetch.mockRejectedValue(new Error('socket hang up'));
      const caller = agentSkillsRouter.createCaller(createTestContext(userId));

      await expect(
        caller.importFromUrl({ url: 'https://example.com/skill.zip' }),
      ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    });
  });
});
