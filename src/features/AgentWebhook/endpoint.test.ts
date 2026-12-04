import { describe, expect, it } from 'vitest';

import { curlExamples, KEY_PLACEHOLDER } from './endpoint';

const url = 'https://app.test/api/webhooks/inbound/0d6f';

describe('curlExamples', () => {
  it('posts to the fixed URL with the key as a Bearer header in every header example', () => {
    const examples = curlExamples(url, 'k-123');
    for (const command of [examples.json, examples.text, examples.thread]) {
      expect(command).toContain(`'${url}`);
      expect(command).toContain("-H 'Authorization: Bearer k-123'");
    }
    expect(examples.thread).toContain(`${url}?thread=ticket-42`);
    expect(examples.thread).toContain('Idempotency-Key');
  });

  it('puts the key in ?key= and sends no header for a sender that only takes a URL', () => {
    const { urlOnly } = curlExamples(url, 'k-123');
    expect(urlOnly).toContain(`'${url}?key=k-123'`);
    expect(urlOnly).not.toContain('Authorization');
    expect(curlExamples(url).urlOnly).toContain(`?key=${KEY_PLACEHOLDER}'`);
  });

  it('shows a placeholder when the key is not at hand', () => {
    expect(curlExamples(url).text).toContain(`Bearer ${KEY_PLACEHOLDER}`);
  });
});
