import { funasr, ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { StandardErrorType } from '../../types/error';
import { AgentRuntimeError } from '../../utils/createError';

const BaseFunASR = createOpenAICompatibleRuntime({
  models: async ({ client }) => {
    const { data } = await client.models.list();

    // FunASR returns only IDs, including "custom" for a local checkpoint.
    return data.map(({ id }) => {
      const preset = funasr.find((model) => model.id === id);

      return preset ?? { displayName: id, id, type: 'asr' as const };
    });
  },
  provider: ModelProvider.FunASR,
});

export class LobeFunASRAI extends BaseFunASR {
  constructor(options: ConstructorParameters<typeof BaseFunASR>[0] = {}) {
    // Never pick a server-local destination on behalf of an unconfigured user.
    if (!options.baseURL?.trim()) {
      throw AgentRuntimeError.createError(StandardErrorType.BadRequest, {
        message: 'Set the FunASR endpoint, including /v1, in provider settings.',
      });
    }

    // The SDK needs a key. Never forward a different provider's key to FunASR.
    super({ ...options, apiKey: 'funasr-local' });
  }
}
