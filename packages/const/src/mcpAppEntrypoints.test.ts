import { describe, expect, it } from 'vitest';

import {
  getMcpAppEntrypoints,
  isMcpThreadEntrypoint,
  matchesLinkPrefix,
} from './mcpAppEntrypoints';

const meta = {
  'ui': { resourceUri: 'ui://app', visibility: [] },
  'openai/ui': { entrypoints: [{ type: 'thread' }] },
};
describe('thread app discovery', () => {
  it('uses title then annotation then name, and tool icons then server icons', () => {
    expect(
      getMcpAppEntrypoints(
        [
          {
            name: 'one',
            title: 'Title',
            annotations: { title: 'Annotation' },
            icons: [{ src: 'tool.png' }],
            _meta: meta,
          },
          { name: 'two', annotations: { title: 'Annotation' }, _meta: meta },
          { name: 'three', _meta: meta },
        ],
        true,
        [{ src: 'server.png' }],
      ),
    ).toEqual([
      { toolName: 'one', title: 'Title', icon: 'tool.png' },
      { toolName: 'two', title: 'Annotation', icon: 'server.png' },
      { toolName: 'three', title: 'three', icon: 'server.png' },
    ]);
  });
  it('requires a view and thread declaration; does not offer global/file entries', () => {
    expect(
      isMcpThreadEntrypoint({ resourceUri: 'ui://app', entrypoints: [{ type: 'thread' }] }),
    ).toBe(true);
    expect(isMcpThreadEntrypoint({ entrypoints: [{ type: 'thread' }] })).toBe(false);
    expect(
      getMcpAppEntrypoints(
        [
          {
            name: 'global',
            _meta: {
              'ui': { resourceUri: 'ui://app' },
              'lobehub/ui': { entrypoints: [{ type: 'global' }] },
            },
          },
        ],
        true,
      ),
    ).toEqual([]);
  });
  it('carries the links a thread entry opens, and drops prefixes that name no folder', () => {
    const tool = (prefixes: unknown) => ({
      name: 'open',
      _meta: {
        'ui': { resourceUri: 'ui://app' },
        'openai/ui': { entrypoints: [{ type: 'thread' }] },
        'lobehub/ui': { entrypoints: [{ type: 'thread' }, { type: 'link', prefixes }] },
      },
    });
    const prefixesOf = (prefixes: unknown) =>
      getMcpAppEntrypoints([tool(prefixes)], true)[0].linkPrefixes;

    expect(prefixesOf(['https://docs.example.com/a/', 'http://localhost:4000/'])).toEqual([
      'https://docs.example.com/a/',
      'http://localhost:4000/',
    ]);
    expect(prefixesOf(['https://docs.example.com/a', 'file:///tmp/', 'https://', 7])).toBe(
      undefined,
    );
    expect(prefixesOf('https://docs.example.com/')).toBe(undefined);
  });
  it('matches a link by origin and folder, never by text', () => {
    const prefix = 'https://docs.example.com/a/';
    expect(matchesLinkPrefix('https://docs.example.com/a/one?x=1#two', prefix)).toBe(true);
    expect(matchesLinkPrefix('https://docs.example.com/ab', prefix)).toBe(false);
    expect(matchesLinkPrefix('https://docs.example.com/a/../b', prefix)).toBe(false);
    expect(matchesLinkPrefix('https://docs.example.com.evil.test/a/one', prefix)).toBe(false);
    expect(matchesLinkPrefix('https://docs.example.com@evil.test/a/one', prefix)).toBe(false);
    expect(matchesLinkPrefix('http://docs.example.com/a/one', prefix)).toBe(false);
    expect(matchesLinkPrefix('not a link', prefix)).toBe(false);
  });
  it('does not inspect metadata with the flag off', () => {
    const tool = {
      name: 'private',
      get _meta() {
        throw new Error('must not parse');
      },
    };
    expect(getMcpAppEntrypoints([tool], false)).toEqual([]);
  });
});
