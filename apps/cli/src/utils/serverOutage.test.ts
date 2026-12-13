import { describe, expect, it } from 'vitest';

import { describeUploadFailure, isServerOutageError } from './serverOutage';

const htmlPage = () => new SyntaxError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`);

describe('isServerOutageError', () => {
  it('treats an edge error page as an outage', () => {
    expect(isServerOutageError(htmlPage())).toBe(true);
  });

  it('treats 5xx codes and statuses as an outage', () => {
    expect(isServerOutageError({ data: { code: 'SERVICE_UNAVAILABLE' } })).toBe(true);
    expect(isServerOutageError({ data: { httpStatus: 502 } })).toBe(true);
  });

  it('leaves request errors and unexplained failures alone', () => {
    expect(isServerOutageError({ data: { code: 'UNAUTHORIZED', httpStatus: 401 } })).toBe(false);
    expect(isServerOutageError(new Error('fetch failed'))).toBe(false);
  });
});

describe('describeUploadFailure', () => {
  it('replaces the raw parse error with what happened', () => {
    expect(describeUploadFailure(htmlPage())).toContain('temporarily unavailable');
    expect(describeUploadFailure(htmlPage())).not.toContain('DOCTYPE');
  });

  it('keeps other messages as they are', () => {
    expect(describeUploadFailure(new Error('offline'))).toBe('offline');
  });
});
