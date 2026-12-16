import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { StandardErrorType } from '../../types/error';
import { AgentRuntimeError } from '../../utils/createError';

const BaseFunASR = createOpenAICompatibleRuntime({ provider: ModelProvider.FunASR });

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
