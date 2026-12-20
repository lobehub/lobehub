import { Code } from '@connectrpc/connect';
import { describe, expect, it } from 'vitest';

import { type AttemptBoundary, classifyFailure } from './modelEvidence';
import { selectedOptions } from './modelSampling';

const options = {
  temperature: 0,
  top_p: 0.9,
  presence_penalty: 0.3,
  frequency_penalty: 0,
  max_tokens: 20,
  deploymentName: 'fixed',
};
const frozen = JSON.stringify(options);
const boundary: AttemptBoundary = {
  called: true,
  diagnostics: {},
  digest: 'model',
  output: false,
  trace: true,
  payload: { model: 'm', messages: [], ...options },
};
describe('safe sampler downgrade', () => {
  it.each(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'] as const)(
    'only omits %s when a provider rejects the option',
    (param) => {
      const { [param]: _, ...others } = options;
      const error = { status: 400, code: 'unsupported_parameter', error: { param } };
      expect(classifyFailure(boundary, error)).toEqual({
        errorClass: 'unsupported_' + param,
        disposition: 'rejected',
      });
      expect(
        classifyFailure(boundary, { status: 422, message: "Unsupported value: '" + param + "'" })
          .errorClass,
      ).toBe('unsupported_' + param);
      expect(classifyFailure({ ...boundary, output: true }, error).disposition).toBe('unknown');
      expect(classifyFailure(boundary, { ...error, status: 403 }).errorClass).toBe(
        'provider_error',
      );
      expect(selectedOptions(frozen, JSON.stringify(others))).toEqual(others);
      expect(selectedOptions(frozen, undefined)).toEqual(options);
    },
  );
  it('rejects altered output bounds, deployment, new fields or multiple omissions', () => {
    for (const next of [
      {},
      { ...options, temperature: 0.5 },
      { ...options, deploymentName: 'different' },
      { ...options, extra: 'option' },
      { ...options, max_tokens: undefined },
      { ...options, temperature: undefined, top_p: undefined },
      null,
      [],
    ]) {
      expect(() => selectedOptions(frozen, JSON.stringify(next))).toThrow(
        expect.objectContaining({ code: Code.InvalidArgument }),
      );
    }
    expect(() => selectedOptions(frozen, '{')).toThrow(
      expect.objectContaining({ code: Code.InvalidArgument }),
    );
  });
  it.each(['other', 'max_tokens', 'temperature.invalid', 'tools[0].parameters'])(
    'never treats %s as a sampler',
    (param) => {
      expect(
        classifyFailure(boundary, { status: 400, code: 'unsupported_parameter', param }).errorClass,
      ).toBe('unsupported_parameter');
    },
  );
  it('does not strip tools or retry a sampler absent from the actual request', () => {
    expect(
      classifyFailure(
        { ...boundary, payload: { model: 'm', messages: [] } },
        { status: 400, code: 'unsupported_parameter', param: 'temperature' },
      ).errorClass,
    ).toBe('unsupported_parameter');
    expect(
      classifyFailure(boundary, { status: 400, code: 'unsupported_parameter', param: 'tools' })
        .errorClass,
    ).toBe('unsupported_feature');
  });
});
