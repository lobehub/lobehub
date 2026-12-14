import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getUserMemoryEmbeddingModel,
  parseMemoryExtractionConfig,
} from './parseMemoryExtractionConfig';

// `knowledgeEnv` snapshots `process.env` at import, the way a server process does at boot; read it
// live here so each case can stand for a restart with different env.
vi.mock('@/envs/knowledge', () => ({
  knowledgeEnv: {
    get DEFAULT_FILES_CONFIG() {
      return process.env.DEFAULT_FILES_CONFIG;
    },
  },
}));

const WORKFLOW_PARALLELISM_ENV = 'MEMORY_USER_MEMORY_WORKFLOW_PROCESS_USER_TOPICS_PARALLELISM';

const EMBEDDING_ENV_KEYS = [
  'DEFAULT_FILES_CONFIG',
  'MEMORY_USER_MEMORY_EMBEDDING_API_KEY',
  'MEMORY_USER_MEMORY_EMBEDDING_MODEL',
  'MEMORY_USER_MEMORY_EMBEDDING_PROVIDER',
  'MEMORY_USER_MEMORY_GATEKEEPER_API_KEY',
  'MEMORY_USER_MEMORY_LAYER_EXTRACTOR_PROVIDER',
] as const;

const originalEnv = Object.fromEntries(
  [WORKFLOW_PARALLELISM_ENV, ...EMBEDDING_ENV_KEYS].map((key) => [key, process.env[key]]),
);

describe('parseMemoryExtractionConfig', () => {
  beforeEach(() => {
    for (const key of EMBEDDING_ENV_KEYS) delete process.env[key];
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('defaults process-user-topics workflow parallelism to 25', () => {
    delete process.env[WORKFLOW_PARALLELISM_ENV];

    expect(parseMemoryExtractionConfig().workflow?.processUserTopicsParallelism).toBe(25);
  });

  it('parses process-user-topics workflow parallelism from env', () => {
    process.env[WORKFLOW_PARALLELISM_ENV] = '17';

    expect(parseMemoryExtractionConfig().workflow?.processUserTopicsParallelism).toBe(17);
  });

  it('falls back to 25 when process-user-topics workflow parallelism env is invalid', () => {
    process.env[WORKFLOW_PARALLELISM_ENV] = '0';

    expect(parseMemoryExtractionConfig().workflow?.processUserTopicsParallelism).toBe(25);

    process.env[WORKFLOW_PARALLELISM_ENV] = 'abc';

    expect(parseMemoryExtractionConfig().workflow?.processUserTopicsParallelism).toBe(25);
  });

  describe('embedding model', () => {
    it('falls back to the built-in embedding model, not the extractor chat model', () => {
      const { embedding } = parseMemoryExtractionConfig();

      expect(embedding).toMatchObject({ model: 'text-embedding-3-small', provider: 'openai' });
    });

    // #15695 / #15127: the deployment-wide embedding setting used to reach file indexing only.
    it('follows DEFAULT_FILES_CONFIG when no memory embedding env is set', () => {
      process.env.DEFAULT_FILES_CONFIG = 'embedding_model=ollama/nomic-embed-text-v2-moe:latest';

      expect(parseMemoryExtractionConfig().embedding).toMatchObject({
        model: 'nomic-embed-text-v2-moe:latest',
        provider: 'ollama',
      });
      expect(getUserMemoryEmbeddingModel()).toEqual({
        model: 'nomic-embed-text-v2-moe:latest',
        provider: 'ollama',
      });
    });

    it('does not hand another provider key to the DEFAULT_FILES_CONFIG provider', () => {
      process.env.DEFAULT_FILES_CONFIG = 'embedding_model=ollama/bge-m3';
      process.env.MEMORY_USER_MEMORY_GATEKEEPER_API_KEY = 'sk-openai';

      expect(parseMemoryExtractionConfig().embedding.apiKey).toBeUndefined();
    });

    it('lets MEMORY_USER_MEMORY_EMBEDDING_* override DEFAULT_FILES_CONFIG', () => {
      process.env.DEFAULT_FILES_CONFIG = 'embedding_model=ollama/bge-m3';
      process.env.MEMORY_USER_MEMORY_EMBEDDING_PROVIDER = 'siliconflow';
      process.env.MEMORY_USER_MEMORY_EMBEDDING_MODEL = 'Qwen/Qwen3-Embedding-0.6B';
      process.env.MEMORY_USER_MEMORY_EMBEDDING_API_KEY = 'sk-sf';

      expect(parseMemoryExtractionConfig().embedding).toMatchObject({
        apiKey: 'sk-sf',
        model: 'Qwen/Qwen3-Embedding-0.6B',
        provider: 'siliconflow',
      });
      // Memory search and tool writes embed with the same model extraction stores vectors with.
      expect(getUserMemoryEmbeddingModel()).toEqual({
        model: 'Qwen/Qwen3-Embedding-0.6B',
        provider: 'siliconflow',
      });
    });

    it('keeps the layer extractor provider for a memory model set without a provider', () => {
      process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_PROVIDER = 'azure';
      process.env.MEMORY_USER_MEMORY_EMBEDDING_MODEL = 'text-embedding-3-large';

      expect(parseMemoryExtractionConfig().embedding).toMatchObject({
        model: 'text-embedding-3-large',
        provider: 'azure',
      });
    });

    it('ignores an invalid DEFAULT_FILES_CONFIG instead of failing the memory config', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      process.env.DEFAULT_FILES_CONFIG = 'embedding_model=no-slash';

      expect(parseMemoryExtractionConfig().embedding).toMatchObject({
        model: 'text-embedding-3-small',
        provider: 'openai',
      });

      error.mockRestore();
    });

    it('logs the effective embedding model once per distinct value', () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      process.env.DEFAULT_FILES_CONFIG = 'embedding_model=ollama/log-once-model';

      parseMemoryExtractionConfig();
      parseMemoryExtractionConfig();

      expect(info).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith(
        '[user-memory] embedding model: ollama/log-once-model (DEFAULT_FILES_CONFIG)',
      );

      info.mockRestore();
    });
  });
});
