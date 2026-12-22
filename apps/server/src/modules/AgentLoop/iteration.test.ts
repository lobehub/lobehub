import { fromBinary, fromJson, toBinary, toJson } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';

import { ProposalSchema } from './proto/action_pb';
import { RunRecordSchema, StreamModelRequestSchema } from './proto/loop_pb';
import { TraceStepSchema } from './proto/trace_pb';

describe('iteration numbering on the host and worker boundary', () => {
  it.each([
    [ProposalSchema, 10],
    [StreamModelRequestSchema, 9],
    [RunRecordSchema, 1],
    [TraceStepSchema, 2],
  ] as const)('keeps the field number for %s', (schema, field) => {
    const bytes = Uint8Array.of(field * 8, 7);
    const json = { iterationNo: 7 };
    expect(schema.field.iterationNo).toMatchObject({ name: 'iteration_no', number: field });
    expect(toJson(schema, fromBinary(schema, bytes))).toEqual(json);
    expect(toBinary(schema, fromJson(schema, json))).toEqual(bytes);
  });
});
