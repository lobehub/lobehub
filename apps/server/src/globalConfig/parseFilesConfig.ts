import { DEFAULT_FILES_CONFIG } from '@/const/settings/knowledge';
import { type SystemEmbeddingConfig } from '@/types/knowledgeBase';
import { type FilesConfig } from '@/types/user/settings/filesConfig';

const protectedKeys = Object.keys({
  embedding_model: null,
  query_mode: null,
  reranker_model: null,
});

/**
 * `docker run --env-file` and some panels keep the quotes of `KEY="value"`, which would turn the
 * first key into `"embedding_model` and silently drop the whole setting.
 */
const stripWrappingQuotes = (value: string) => value.replace(/^(["'])(.*)\1$/s, '$2').trim();

export const parseFilesConfig = (envString: string = ''): SystemEmbeddingConfig => {
  if (!envString) return DEFAULT_FILES_CONFIG;
  const config: FilesConfig = {} as any;

  // Handle full-width commas, wrapping quotes and extra spaces
  const envValue = stripWrappingQuotes(envString.replaceAll('，', ',').trim());

  const pairs = envValue.split(',');

  for (const pair of pairs) {
    const [key, value] = pair.split('=').map((s) => s.trim());

    if (key && value) {
      const [provider, ...modelParts] = value.split('/');
      const model = modelParts.join('/');

      if (protectedKeys.includes(key)) {
        switch (key) {
          case 'embedding_model': {
            if (!provider || !model) {
              throw new Error(
                'Invalid environment variable format.  expected of the form embedding_model=provider/model',
              );
            }
            config.embeddingModel = { model: model.trim(), provider: provider.trim() };
            break;
          }
          case 'reranker_model': {
            if (!provider || !model) {
              throw new Error(
                'Invalid environment variable format.  expected of the form reranker_model=provider/model',
              );
            }
            config.rerankerModel = { model: model.trim(), provider: provider.trim() };
            break;
          }
          case 'query_mode': {
            config.queryMode = value;
            break;
          }
          default: {
            throw new Error(
              'Invalid environment variable format. expected one of embedding_model, reranker_model, query_mode',
            );
          }
        }
      } else {
        console.warn(
          `[DEFAULT_FILES_CONFIG] ignoring unknown key "${key}"; expected one of ${protectedKeys.join(', ')}`,
        );
      }
    } else {
      throw new Error('Invalid environment variable format.');
    }
  }
  return config;
};
