import type { GenerateContentConfig, GoogleGenAI } from '@google/genai';
import { FunctionCallingConfigMode, Type as SchemaType } from '@google/genai';
import Debug from 'debug';
import type { Pricing } from 'model-bank';

import { buildGoogleTool } from '../../core/contextBuilders/google';
import { convertGoogleAIUsage } from '../../core/usageConverters/google-ai';
import type { ChatCompletionTool, GenerateObjectOptions, GenerateObjectSchema } from '../../types';

const debug = Debug('lobe-mode-runtime:google:generateObject');

enum HarmCategory {
  HARM_CATEGORY_DANGEROUS_CONTENT = 'HARM_CATEGORY_DANGEROUS_CONTENT',
  HARM_CATEGORY_HARASSMENT = 'HARM_CATEGORY_HARASSMENT',
  HARM_CATEGORY_HATE_SPEECH = 'HARM_CATEGORY_HATE_SPEECH',
  HARM_CATEGORY_SEXUALLY_EXPLICIT = 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
}

enum HarmBlockThreshold {
  BLOCK_NONE = 'BLOCK_NONE',
}

const modelsOffSafetySettings = new Set(['gemini-2.0-flash-exp']);

function getThreshold(model: string, safetyBlockThreshold?: string): HarmBlockThreshold {
  if (safetyBlockThreshold) {
    return safetyBlockThreshold as HarmBlockThreshold;
  }
  if (modelsOffSafetySettings.has(model)) {
    return 'OFF' as HarmBlockThreshold; // https://discuss.ai.google.dev/t/59352
  }
  return HarmBlockThreshold.BLOCK_NONE;
}

const convertType = (type: string): SchemaType => {
  switch (type) {
    case 'string': {
      return SchemaType.STRING;
    }
    case 'number': {
      return SchemaType.NUMBER;
    }
    case 'integer': {
      return SchemaType.INTEGER;
    }
    case 'boolean': {
      return SchemaType.BOOLEAN;
    }
    case 'array': {
      return SchemaType.ARRAY;
    }
    case 'object': {
      return SchemaType.OBJECT;
    }
    default: {
      return SchemaType.STRING;
    }
  }
};

/**
 * Convert OpenAI JSON schema to Google Gemini schema format
 */
export const convertOpenAISchemaToGoogleSchema = (openAISchema: GenerateObjectSchema): any => {
  // Check whether a schema type is (or includes) STRING / OBJECT.
  // Handles both `type: 'string'` and nullable `type: ['string', 'null']`.
  const isStringType = (t: unknown): boolean =>
    typeof t === 'string' ? t === 'string' : Array.isArray(t) && t.includes('string');
  const isObjectType = (t: unknown): boolean =>
    typeof t === 'string' ? t === 'object' : Array.isArray(t) && t.includes('object');

  const convertSchema = (schema: any): any => {
    if (!schema) return schema;

    // Gemini has no `null` type: a nullable union (`anyOf: [X, { type: 'null' }]` or
    // `type: [X, 'null']`) becomes X with `nullable: true`. Otherwise `anyOf` was dropped and
    // the node fell back to STRING, so Gemini returned numbers as strings.
    const { anyOf, ...rest } = schema;
    const nonNullBranches = anyOf?.filter((branch: any) => branch?.type !== 'null');
    if (nonNullBranches?.length === 1 && nonNullBranches.length < anyOf.length) {
      return { ...convertSchema({ ...rest, ...nonNullBranches[0] }), nullable: true };
    }
    const nonNullTypes = Array.isArray(schema.type)
      ? schema.type.filter((type: string) => type !== 'null')
      : undefined;
    if (nonNullTypes?.length === 1 && nonNullTypes.length < schema.type.length) {
      return { ...convertSchema({ ...schema, type: nonNullTypes[0] }), nullable: true };
    }

    // convertType handles single string types; for array types (nullable)
    // default to STRING which is safe for Gemini Schema proto.
    const typeArg: string = Array.isArray(schema.type) ? 'string' : schema.type;
    const converted: any = {
      type: convertType(typeArg),
    };

    if (schema.description) {
      converted.description = schema.description;
    }

    // Only include enum if type is STRING and enum is non-empty.
    // Gemini proto: enum is only allowed for STRING type.
    // @see https://linear.app/lobehub/issue/
    if (schema.enum && schema.enum.length > 0 && isStringType(schema.type)) {
      converted.enum = schema.enum;
    }

    if (schema.properties) {
      converted.properties = {};
      for (const [key, value] of Object.entries(schema.properties)) {
        converted.properties[key] = convertSchema(value);
      }
    }

    if (schema.items) {
      converted.items = convertSchema(schema.items);
    }

    // Only include required if type is OBJECT and required is non-empty.
    // Gemini proto: required is only allowed for OBJECT type.
    // @see https://linear.app/lobehub/issue/
    if (schema.required && schema.required.length > 0 && isObjectType(schema.type)) {
      converted.required = schema.required;
    }

    if (schema.propertyOrdering) {
      converted.propertyOrdering = schema.propertyOrdering;
    }

    return converted;
  };

  return convertSchema(openAISchema.schema);
};

/**
 * Generate structured output using Google Gemini API
 * @see https://ai.google.dev/gemini-api/docs/structured-output
 */
export const createGoogleGenerateObject = async (
  client: GoogleGenAI,
  payload: {
    contents: any[];
    model: string;
    safetyBlockThreshold?: string;
    schema: GenerateObjectSchema;
  },
  options?: GenerateObjectOptions,
  pricing?: Pricing,
) => {
  const { schema, contents, model, safetyBlockThreshold } = payload;

  debug('createGoogleGenerateObject started', {
    contentsLength: contents.length,
    hasSchema: !!schema,
    model,
  });

  // Convert OpenAI schema to Google schema format
  const responseSchema = convertOpenAISchemaToGoogleSchema(schema);
  debug('Schema conversion completed', {
    convertedSchema: responseSchema,
    originalSchema: schema,
  });

  const config: GenerateContentConfig = {
    abortSignal: options?.signal,
    responseMimeType: 'application/json',
    responseSchema,
    // avoid wide sensitive words
    safetySettings: [
      {
        category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
      {
        category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
      {
        category: HarmCategory.HARM_CATEGORY_HARASSMENT,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
      {
        category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
    ],
  };

  debug('Config prepared', {
    hasAbortSignal: !!config.abortSignal,
    hasSafetySettings: !!config.safetySettings,
    model,
    responseMimeType: config.responseMimeType,
  });

  const response = await client.models.generateContent({
    config,
    contents,
    model,
  });

  debug('API response received', { hasText: !!response.text, textLength: response.text?.length });

  if (response.usageMetadata) {
    await options?.onUsage?.(convertGoogleAIUsage(response.usageMetadata, pricing));
  }

  const text = response.text;

  try {
    const result = JSON.parse(text!);
    debug('JSON parsing successful', result);
    return result;
  } catch {
    console.error('parse json error:', text);

    return undefined;
  }
};

/**
 * Generate structured output using Google Gemini API with tools calling
 * @see https://ai.google.dev/gemini-api/docs/function-calling
 */
export const createGoogleGenerateObjectWithTools = async (
  client: GoogleGenAI,
  payload: {
    contents: any[];
    model: string;
    safetyBlockThreshold?: string;
    tools: ChatCompletionTool[];
  },
  options?: GenerateObjectOptions,
  pricing?: Pricing,
) => {
  const { tools, contents, model, safetyBlockThreshold } = payload;

  debug('createGoogleGenerateObjectWithTools started', {
    contentsLength: contents.length,
    model,
    toolsCount: tools.length,
  });

  // Convert tools to Google FunctionDeclaration format
  const functionDeclarations = tools.map(buildGoogleTool);
  debug('Tools conversion completed', { functionDeclarations });

  const config: GenerateContentConfig = {
    abortSignal: options?.signal,
    // avoid wide sensitive words
    safetySettings: [
      {
        category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
      {
        category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
      {
        category: HarmCategory.HARM_CATEGORY_HARASSMENT,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
      {
        category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        threshold: getThreshold(model, safetyBlockThreshold),
      },
    ],
    // Force tool calling with 'any' mode
    toolConfig: {
      functionCallingConfig: {
        mode: FunctionCallingConfigMode.ANY,
      },
    },
    tools: [{ functionDeclarations }],
  };

  debug('Config prepared', {
    hasAbortSignal: !!config.abortSignal,
    hasSafetySettings: !!config.safetySettings,
    hasTools: !!config.tools,
    model,
  });

  const response = await client.models.generateContent({
    config,
    contents,
    model,
  });

  debug('API response received', {
    candidatesCount: response.candidates?.length,
    hasContent: !!response.candidates?.[0]?.content,
  });

  if (response.usageMetadata) {
    await options?.onUsage?.(convertGoogleAIUsage(response.usageMetadata, pricing));
  }

  // Extract function calls from response
  const candidate = response.candidates?.[0];
  if (!candidate?.content?.parts) {
    debug('no content parts in response');
    return undefined;
  }

  const functionCalls = candidate.content.parts
    .filter((part) => part.functionCall)
    .map((part) => ({
      arguments: part.functionCall!.args,
      name: part.functionCall!.name,
    }));

  debug('extracted function calls', { count: functionCalls.length, functionCalls });

  return functionCalls.length > 0 ? functionCalls : undefined;
};
