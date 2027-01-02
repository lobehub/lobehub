// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeSebAIAI, params } from './index';

describe('LobeSebAIAI', () => {
  let instance: InstanceType<typeof LobeSebAIAI>;

  beforeEach(() => {
    instance = new LobeSebAIAI({ apiKey: 'test_api_key' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(new ReadableStream() as any);
  });

  describe('params configuration', () => {
    it('should export params object with correct baseURL', () => {
      expect(params.baseURL).toBe('https://sebaioffical.lovable.app/api/sebaiapi');
    });

    it('should export params with correct provider', () => {
      expect(params.provider).toBe(ModelProvider.SebAI);
    });

    it('should send the API key as X-API-Key (Seb AI does not use Bearer-only auth)', () => {
      const headers = instance['client']['_options'].defaultHeaders;
      expect(headers['X-API-Key']).toBe('test_api_key');
    });
  });

  describe('debug configuration', () => {
    it('should disable debug by default', () => {
      delete process.env.DEBUG_SEBAI_CHAT_COMPLETION;
      const result = params.debug.chatCompletion();
      expect(result).toBe(false);
    });

    it('should enable debug when env is set to 1', () => {
      process.env.DEBUG_SEBAI_CHAT_COMPLETION = '1';
      const result = params.debug.chatCompletion();
      expect(result).toBe(true);
    });
  });

  describe('models function', () => {
    it('should map listed Seb AI models to their curated cards', async () => {
      const mockClient = {
        apiKey: 'test_api_key',
        baseURL: 'https://sebaioffical.lovable.app/api/sebaiapi',
        models: { list: vi.fn().mockResolvedValue({ data: [{ id: 'seb-ai-s1' }, { id: 'seb-ai-coder' }, { id: 'seb-ai-unknown' }] }) },
      } as any;
      const models = await params.models!({ client: mockClient });
      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
      expect(models).toHaveLength(3);
      expect(models[0]).toMatchObject({ id: 'seb-ai-s1', displayName: 'Seb AI S1', enabled: true });
      expect(models[1]).toMatchObject({ id: 'seb-ai-coder', displayName: 'Seb AI Coder', enabled: true });
      expect(models[2]).toMatchObject({ id: 'seb-ai-unknown', enabled: false });
    });

    it('should handle an empty models list', async () => {
      const mockClient = { apiKey: 'test_api_key', baseURL: 'https://sebaioffical.lovable.app/api/sebaiapi', models: { list: vi.fn().mockResolvedValue({ data: [] }) } } as any;
      const models = await params.models!({ client: mockClient });
      expect(models).toHaveLength(0);
    });

    it('should handle a null response', async () => {
      const mockClient = { apiKey: 'test_api_key', baseURL: 'https://sebaioffical.lovable.app/api/sebaiapi', models: { list: vi.fn().mockResolvedValue(null) } } as any;
      const models = await params.models!({ client: mockClient });
      expect(models).toHaveLength(0);
    });
  });
});
