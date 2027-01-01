import { describe, expect, it } from 'vitest';

import {
  activeWebhookRoutes,
  GENERIC_WEBHOOK_IDENTIFIER_PATTERN,
  GenericWebhookConfigSchema,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  LEGACY_DELIVERY_ROUTE_ID,
  MAX_INBOUND_WEBHOOK_ROUTES,
  normalizeGenericWebhookRoutes,
  resolveWebhookDeliveryPlan,
  snapshotWebhookDeliveryPlan,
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

  it('validates routes on GenericWebhookConfigSchema (including unconditional routes) and enforces max route count', () => {
    const valid = GenericWebhookConfigSchema.safeParse({
      autoApprove: true,
      routes: [
        { channelId: 'chn_1', id: 'rt_1', instructions: 'Refund alerts' },
        { channelId: 'chn_direct', id: 'rt_2' },
      ],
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

  it('normalizes legacy delivery alongside routes safely', () => {
    // Only legacy delivery → one enabled unconditional route
    expect(
      normalizeGenericWebhookRoutes({
        delivery: { channelId: 'chn_direct' },
      }),
    ).toEqual([{ channelId: 'chn_direct', id: LEGACY_DELIVERY_ROUTE_ID }]);

    // Legacy delivery + active routes on other channels → paused so upgrading does not spam
    expect(
      normalizeGenericWebhookRoutes({
        delivery: { channelId: 'chn_direct' },
        routes: [{ channelId: 'chn_group', id: 'rt_1', instructions: 'Paid users' }],
      }),
    ).toEqual([
      { channelId: 'chn_group', id: 'rt_1', instructions: 'Paid users' },
      { channelId: 'chn_direct', enabled: false, id: LEGACY_DELIVERY_ROUTE_ID },
    ]);

    // Legacy delivery + all explicit routes paused on other channels → delivery stays active
    expect(
      normalizeGenericWebhookRoutes({
        delivery: { channelId: 'chn_direct' },
        routes: [
          { channelId: 'chn_group', enabled: false, id: 'rt_1', instructions: 'Paid users' },
        ],
      }),
    ).toEqual([
      { channelId: 'chn_group', enabled: false, id: 'rt_1', instructions: 'Paid users' },
      { channelId: 'chn_direct', id: LEGACY_DELIVERY_ROUTE_ID },
    ]);

    // Same target in both delivery and routes → deduped to the explicit route
    expect(
      normalizeGenericWebhookRoutes({
        delivery: { channelId: 'chn_direct' },
        routes: [{ channelId: 'chn_direct', enabled: false, id: 'rt_1', instructions: 'Refunds' }],
      }),
    ).toEqual([{ channelId: 'chn_direct', enabled: false, id: 'rt_1', instructions: 'Refunds' }]);

    // Already at MAX_INBOUND_WEBHOOK_ROUTES → never overflows schema limit by appending rt_delivery
    const fullRoutes = Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES }, (_, i) => ({
      channelId: `chn_${i}`,
      id: `rt_${i}`,
      instructions: `Rule ${i}`,
    }));
    expect(
      normalizeGenericWebhookRoutes({
        delivery: { channelId: 'chn_direct' },
        routes: fullRoutes,
      }),
    ).toHaveLength(MAX_INBOUND_WEBHOOK_ROUTES);
  });

  it('resolves runtime delivery plan across topic, direct fast-path, and routed fan-out', () => {
    expect(resolveWebhookDeliveryPlan({ config: {}, kind: 'generic' })).toEqual({ kind: 'topic' });
    expect(
      resolveWebhookDeliveryPlan({
        config: { routes: [{ channelId: 'chn_direct', id: 'rt_1' }] },
        kind: 'generic',
      }),
    ).toEqual({ delivery: { channelId: 'chn_direct' }, kind: 'direct' });
    expect(
      resolveWebhookDeliveryPlan({
        config: { routes: [{ channelId: 'chn_1', id: 'rt_1', instructions: 'Only errors' }] },
        kind: 'generic',
      }),
    ).toEqual({
      kind: 'routes',
      routes: [{ channelId: 'chn_1', id: 'rt_1', instructions: 'Only errors' }],
    });
    expect(
      resolveWebhookDeliveryPlan({
        config: {
          routes: [
            { channelId: 'chn_1', id: 'rt_1', instructions: 'Only errors' },
            { channelId: 'chn_direct', id: 'rt_2' },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({
      kind: 'routes',
      routes: [
        { channelId: 'chn_1', id: 'rt_1', instructions: 'Only errors' },
        { channelId: 'chn_direct', id: 'rt_2' },
      ],
    });
    expect(
      resolveWebhookDeliveryPlan({
        config: { delivery: { channelId: 'chn_mcp' } },
        kind: 'mcp_events',
      }),
    ).toEqual({ delivery: { channelId: 'chn_mcp' }, kind: 'direct' });

    // Legacy delivery fallback is preserved at runtime even when all 20 explicit routes on other targets are paused
    const pausedFullRoutes = Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES }, (_, i) => ({
      channelId: `chn_${i}`,
      enabled: false,
      id: `rt_${i}`,
      instructions: `Rule ${i}`,
    }));
    expect(
      resolveWebhookDeliveryPlan({
        config: { delivery: { channelId: 'chn_direct' }, routes: pausedFullRoutes },
        kind: 'generic',
      }),
    ).toEqual({ delivery: { channelId: 'chn_direct' }, kind: 'direct' });

    // Legacy delivery fallback is also preserved when a paused route targets the same Channel/Thread
    expect(
      resolveWebhookDeliveryPlan({
        config: {
          delivery: { channelId: 'chn_direct', threadId: 'cht_1' },
          routes: [
            {
              channelId: 'chn_direct',
              enabled: false,
              id: 'rt_1',
              instructions: 'Refunds',
              threadId: 'cht_1',
            },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({ delivery: { channelId: 'chn_direct', threadId: 'cht_1' }, kind: 'direct' });

    // Once legacy delivery is absent, pausing all routes keeps the run in its Topic
    expect(
      resolveWebhookDeliveryPlan({
        config: {
          routes: [
            { channelId: 'chn_direct', enabled: false, id: 'rt_1', instructions: 'Refunds' },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({ kind: 'topic' });
  });

  it('delivers a lone fallback directly when the only condition is paused', () => {
    const fallback = { channelId: 'chn_dm', fallback: true, id: 'rt_dm' };
    const condition = { channelId: 'chn_paid', id: 'rt_paid', instructions: 'Paid users' };
    expect(
      resolveWebhookDeliveryPlan({
        config: { routes: [fallback, { ...condition, enabled: false }] },
        kind: 'generic',
      }),
    ).toEqual({ delivery: { channelId: 'chn_dm' }, kind: 'direct' });
    expect(
      resolveWebhookDeliveryPlan({
        config: { routes: [{ ...fallback, enabled: false }, condition] },
        kind: 'generic',
      }),
    ).toEqual({ kind: 'routes', routes: [condition] });
  });

  it('snapshots delivery plans for immutable historical delivery outcomes', () => {
    expect(snapshotWebhookDeliveryPlan({ kind: 'topic' })).toBe('topic');
    expect(
      snapshotWebhookDeliveryPlan({ delivery: { channelId: 'chn_direct' }, kind: 'direct' }),
    ).toBe('direct');
    expect(
      snapshotWebhookDeliveryPlan({
        kind: 'routes',
        routes: [
          { channelId: 'chn_1', id: 'rt_1' },
          { channelId: 'chn_2', id: 'rt_2', instructions: '   ' },
        ],
      }),
    ).toBe('routes_always');
    expect(
      snapshotWebhookDeliveryPlan({
        kind: 'routes',
        routes: [
          { channelId: 'chn_1', id: 'rt_1' },
          { channelId: 'chn_2', id: 'rt_2', instructions: 'Only urgent alerts' },
        ],
      }),
    ).toBe('routes_conditional');
  });
});
