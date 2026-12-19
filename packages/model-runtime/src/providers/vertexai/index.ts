import type { GoogleGenAIOptions } from '@google/genai';
import { GoogleGenAI } from '@google/genai';

import { AgentRuntimeErrorType } from '../../types/error';
import { AgentRuntimeError } from '../../utils/createError';
import type { ModelIdMappingOptions } from '../../utils/modelIdMapping';
import { LobeGoogleAI } from '../google';

const DEFAULT_VERTEXAI_LOCATION = 'global';
type VertexAIInitOptions = GoogleGenAIOptions &
  ModelIdMappingOptions & {
    /** Provider id the runtime reports and prices with; defaults to `vertexai`. */
    id?: string;
    maxRetries?: number;
    /** Optional Google HarmBlockThreshold override applied to the standard safety categories. */
    safetyBlockThreshold?: string;
  };

export class LobeVertexAI extends LobeGoogleAI {
  static initFromVertexAI(params?: VertexAIInitOptions) {
    try {
      const { id, modelIdMapping, safetyBlockThreshold, maxRetries, ...googleOptions } =
        params ?? {};
      const client = new GoogleGenAI({
        ...googleOptions,
        ...(maxRetries === 0 && {
          httpOptions: { ...googleOptions.httpOptions, retryOptions: { attempts: 1 } },
        }),
        location: googleOptions.location ?? DEFAULT_VERTEXAI_LOCATION, // @google/genai throws an error if location is not provided
        vertexai: true,
      });

      return new LobeGoogleAI({
        apiKey: 'avoid-error',
        client,
        id,
        isVertexAi: true,
        modelIdMapping,
        safetyBlockThreshold,
      });
    } catch (e) {
      const err = e as Error;

      if (err.name === 'IllegalArgumentError') {
        throw AgentRuntimeError.createError(AgentRuntimeErrorType.InvalidVertexCredentials, {
          message: err.message,
        });
      }

      throw e;
    }
  }
}
