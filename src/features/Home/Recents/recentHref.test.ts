import { describe, expect, it } from 'vitest';

import { getRecentHref, getRouteTopicId, isTopicDraftRoute } from './recentHref';

describe('getRecentHref', () => {
  it('opens an agent conversation beside the Home sidebar', () => {
    expect(getRecentHref({ id: 'tpc_1', routePath: '/agent/agt_1/tpc_1', type: 'topic' })).toBe(
      '/topic/tpc_1',
    );
  });

  it('keeps group chats, inbox-less topics and pages on their own route', () => {
    expect(getRecentHref({ id: 'tpc_1', routePath: '/group/grp_1/tpc_1', type: 'topic' })).toBe(
      '/group/grp_1/tpc_1',
    );
    expect(getRecentHref({ id: 'tpc_1', routePath: '/', type: 'topic' })).toBe('/');
    expect(
      getRecentHref({ id: 'docs_1', routePath: '/resource/page/docs_1', type: 'document' }),
    ).toBe('/resource/page/docs_1');
  });
});

describe('getRouteTopicId', () => {
  it('reads the topic of a standalone topic page only', () => {
    expect(getRouteTopicId('/topic/tpc_1')).toBe('tpc_1');
    expect(getRouteTopicId('/topic/tpc_1/extra')).toBeUndefined();
    expect(getRouteTopicId('/agent/agt_1/tpc_1')).toBeUndefined();
    expect(getRouteTopicId('/')).toBeUndefined();
  });
});

describe('isTopicDraftRoute', () => {
  it('matches the new conversation page only', () => {
    expect(isTopicDraftRoute('/topic')).toBe(true);
    expect(isTopicDraftRoute('/topic/tpc_1')).toBe(false);
    expect(isTopicDraftRoute('/')).toBe(false);
  });
});
