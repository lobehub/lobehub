import { describe, expect, it } from 'vitest';

import { classifyLink } from '../link';

const candidate = (type: string, address: string) => ({ address, type });

describe('classifyLink', () => {
  it('calls a path between two private addresses the local network, however it was found', () => {
    expect(
      classifyLink({
        local: candidate('host', '10.0.0.12'),
        remote: candidate('host', '10.0.0.89'),
      }),
    ).toBe('lan');
    expect(
      classifyLink({
        local: candidate('host', '192.168.1.4'),
        remote: candidate('prflx', '172.20.3.9'),
      }),
    ).toBe('lan');
    expect(
      classifyLink({ local: candidate('host', 'fe80::1'), remote: candidate('host', 'fd12::7') }),
    ).toBe('lan');
  });

  it('keeps a VPN overlay and public addresses off the local network profile', () => {
    expect(
      classifyLink({
        local: candidate('host', '100.64.1.2'),
        remote: candidate('host', '100.70.3.4'),
      }),
    ).toBe('direct');
    expect(
      classifyLink({
        local: candidate('srflx', '203.0.113.7'),
        remote: candidate('host', '10.0.0.2'),
      }),
    ).toBe('direct');
  });

  it('reports a relayed path, whatever the addresses', () => {
    expect(
      classifyLink({
        local: candidate('relay', '10.0.0.2'),
        remote: candidate('host', '10.0.0.3'),
      }),
    ).toBe('relay');
  });

  it('knows nothing before a pair is selected', () => {
    expect(classifyLink(null)).toBeUndefined();
  });
});
