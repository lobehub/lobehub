import { describe, expect, it } from 'vitest';

import {
  activeWebhookRoutes,
  GENERIC_WEBHOOK_IDENTIFIER_PATTERN,
  GenericWebhookConfigSchema,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  MAX_INBOUND_WEBHOOK_ROUTES,
  uniqueGenericWebhookIdentifier,
} from './inboundWebhook';

describe('genericWebhookIdentifierFromName', () => {
  it.each([
    ['CI alerts', 'ci-alerts'],
    ['  GitHub → PR #42 ', 'github-pr-42'],
    ['Café déjà vu', 'cafe-deja-vu'],
    ['告警通知', 'webhook'],
    ['', 'webhook'],
    [null, 'webhook'],
    [`${'a'.repeat(47)} b`, 'a'.repeat(47)],
  ])('%j → %s', (name, expected) => {
    const identifier = genericWebhookIdentifierFromName(name);
    expect(identifier).toBe(expected);
    expect(identifier).toMatch(GENERIC_WEBHOOK_IDENTIFIER_PATTERN);
  });
});

describe('uniqueGenericWebhookIdentifier', () => {
  it('numbers an identifier the agent already uses', () => {
    expect(uniqueGenericWebhookIdentifier('webhook', new Set())).toBe('webhook');
    expect(uniqueGenericWebhookIdentifier('webhook', new Set(['webhook']))).toBe('webhook-2');
    expect(uniqueGenericWebhookIdentifier('webhook', new Set(['webhook', 'webhook-2']))).toBe(
      'webhook-3',
    );
  });

  it('stays within the length limit', () => {
    const base = 'a'.repeat(48);
    const next = uniqueGenericWebhookIdentifier(base, new Set([base]));
    expect(next).toBe(`${'a'.repeat(46)}-2`);
    expect(next).toMatch(GENERIC_WEBHOOK_IDENTIFIER_PATTERN);
  });
});

describe('genericWebhookIdentifierOf', () => {
  it('reads the stored identifier, or a distinct one for webhooks made before identifiers', () => {
    expect(genericWebhookIdentifierOf({ config: { identifier: 'ci' }, id: 'x' })).toBe('ci');
    expect(
      genericWebhookIdentifierOf({ config: {}, id: '0b6f3c2a-1111-2222-3333-444455556666' }),
    ).toBe('webhook-0b6f3c2a');
  });
});

describe('Layer 2 webhook routes schema and helpers', () => {
  it('filters active routes (enabled omitted or true)', () => {
    const routes = [
      { channelId: 'chn_1', id: 'rt_1', instructions: 'Refunds only' },
      { channelId: 'chn_2', enabled: false, id: 'rt_2', instructions: 'Paused' },
      { channelId: 'chn_3', enabled: true, id: 'rt_3', instructions: 'Bugs', threadId: 'cht_1' },
    ];
    expect(activeWebhookRoutes({ routes }).map((r) => r.id)).toEqual(['rt_1', 'rt_3']);
    expect(activeWebhookRoutes({})).toEqual([]);
  });

  it('validates routes on GenericWebhookConfigSchema and enforces max route count', () => {
    const valid = GenericWebhookConfigSchema.safeParse({
      autoApprove: true,
      routes: [{ channelId: 'chn_1', id: 'rt_1', instructions: 'Refund alerts' }],
      topicMode: 'new',
    });
    expect(valid.success).toBe(true);

    const tooMany = GenericWebhookConfigSchema.safeParse({
      autoApprove: true,
      routes: Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES + 1 }, (_, i) => ({
        channelId: `chn_${i}`,
        id: `rt_${i}`,
        instructions: 'Rule',
      })),
      topicMode: 'new',
    });
    expect(tooMany.success).toBe(false);
  });
});
