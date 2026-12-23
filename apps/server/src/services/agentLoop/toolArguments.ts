import { checkToolArguments } from '@lobechat/utils';
import { isRecord } from '@lobechat/utils/object';
import Ajv from 'ajv';
import Ajv2019 from 'ajv/dist/2019';
import Ajv2020 from 'ajv/dist/2020';

import { invalid } from './state';

export type CallError = { code: string; content: string; message: string };
type Checked =
  { args: Record<string, unknown>; error?: never } | { args?: never; error: CallError };

const failure = (code: string, message: string): Checked => ({
  error: { code, message, content: message },
});

function compile(schema: Record<string, unknown>) {
  // Never resolve schema references over the network.
  const dialect = schema.$schema;
  const Engine =
    dialect === 'https://json-schema.org/draft/2020-12/schema'
      ? Ajv2020
      : dialect === 'https://json-schema.org/draft/2019-09/schema'
        ? Ajv2019
        : Ajv;
  const ajv = new Engine({ strict: false, validateFormats: false });
  return { ajv, validate: ajv.compile(schema) };
}

/** Explain unusable arguments to the model. The texts for a missing or broken
 * payload are the ones the tool executors return. */
export function checkArguments(value: string, schemaJson: string): Checked {
  const schema: unknown = JSON.parse(schemaJson || '{}');
  const required = isRecord(schema) && Array.isArray(schema.required) ? schema.required : [];
  if (!value.trim() && required.length)
    return failure(
      'EMPTY_ARGUMENTS',
      'The tool call arrived with an empty arguments string, so the tool was not invoked. ' +
        'The arguments were either not generated or lost in transit before reaching the tool. ' +
        'Resend the call with the complete JSON arguments, including the required parameters: ' +
        `${required.join(', ')}.`,
    );
  const broken = checkToolArguments(value);
  if (broken) return { error: broken };
  const args: unknown = value.trim() ? JSON.parse(value) : {};
  if (!isRecord(args))
    return failure(
      'INVALID_ARGUMENTS',
      'The tool call arguments must be a JSON object, so the tool was not invoked. Resend the call with corrected arguments.',
    );
  if (!isRecord(schema)) return { args };
  let compiled: ReturnType<typeof compile>;
  try {
    compiled = compile(schema);
  } catch {
    // A tool can publish a schema that this validator does not support. Its
    // own server still checks the arguments when the call arrives.
    return { args };
  }
  const { ajv, validate } = compiled;
  if (validate(args) === false)
    return failure(
      'INVALID_ARGUMENTS',
      'The arguments do not match the parameters of this tool, so the tool was not invoked: ' +
        `${ajv.errorsText(validate.errors, { dataVar: '' }).trim()}. ` +
        'Resend the call with corrected arguments.',
    );
  return { args };
}

export function parseArgs(value: string, schemaJson: string) {
  const { args } = checkArguments(value, schemaJson);
  if (!args) invalid();
  return args;
}

/** The arguments of a call that has already been checked. */
export function readArgs(value: string): unknown {
  return value.trim() ? JSON.parse(value) : {};
}
