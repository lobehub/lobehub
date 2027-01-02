import { describe, expect, it } from 'vitest';

import {
  activeWebhookRoutes,
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  GENERIC_WEBHOOK_IDENTIFIER_PATTERN,
  GenericWebhookConfigSchema,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  LEGACY_DELIVERY_ROUTE_ID,
  MAX_INBOUND_WEBHOOK_BRANCHES,
  MAX_INBOUND_WEBHOOK_ROUTES,
  normalizeGenericWebhookBranches,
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

  it('resolves runtime delivery plan across topic, direct fast-path, and piecewise branch fan-out', () => {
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
      branches: [
        {
          condition: 'Only errors',
          id: 'rt_1',
          targets: [{ channelId: 'chn_1', id: 'rt_1' }],
        },
        {
          fallback: true,
          id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
          targets: [],
        },
      ],
      kind: 'branches',
    });
    // Legacy conditional + always routes preserve delivery to the always target across all branches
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
      branches: [
        {
          condition: 'Only errors',
          id: 'rt_1',
          targets: [
            { channelId: 'chn_1', id: 'rt_1' },
            { channelId: 'chn_direct', id: 'rt_1_rt_2' },
          ],
        },
        {
          fallback: true,
          id: 'rt_2',
          targets: [{ channelId: 'chn_direct', id: 'rt_2' }],
        },
      ],
      kind: 'branches',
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

  it('delivers a lone fallback directly when the only condition is paused unless custom target instructions exist', () => {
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
    ).toEqual({
      branches: [
        {
          condition: 'Paid users',
          id: 'rt_paid',
          targets: [{ channelId: 'chn_paid', id: 'rt_paid' }],
        },
        {
          fallback: true,
          id: 'rt_dm',
          targets: [],
        },
      ],
      kind: 'branches',
    });

    // Single target on fallback WITH custom target instructions uses branches tool delivery, not raw direct hook
    expect(
      resolveWebhookDeliveryPlan({
        config: {
          branches: [
            {
              fallback: true,
              id: 'br_else',
              targets: [
                { channelId: 'chn_dm', id: 'tg_dm', instructions: 'One-line brief summary only' },
              ],
            },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({
      branches: [
        {
          fallback: true,
          id: 'br_else',
          targets: [
            { channelId: 'chn_dm', id: 'tg_dm', instructions: 'One-line brief summary only' },
          ],
        },
      ],
      kind: 'branches',
    });
  });

  it('validates piecewise branches with multi-channel parallel targets, same channel across branches, and silent branches', () => {
    const valid = GenericWebhookConfigSchema.safeParse({
      autoApprove: false,
      branches: [
        {
          condition: 'Spam or automated bounce emails',
          id: 'br_spam',
          targets: [],
        },
        {
          condition: 'Paid user support issue',
          id: 'br_paid',
          targets: [
            { channelId: 'chn_support', id: 'tg_1', instructions: 'Full support ticket' },
            { channelId: 'chn_oncall', id: 'tg_2', instructions: 'One-line alert' },
          ],
        },
        {
          condition: 'Free user bug report',
          id: 'br_free',
          // Reusing chn_support in another branch with different instructions is allowed
          targets: [{ channelId: 'chn_support', id: 'tg_3', instructions: 'Standard summary' }],
        },
        {
          fallback: true,
          id: 'br_else',
          targets: [{ channelId: 'chn_dm', id: 'tg_4', instructions: 'Brief digest' }],
        },
      ],
      topicMode: 'new',
    });
    expect(valid.success).toBe(true);

    // Duplicate target within the SAME branch is rejected
    const duplicateInSameBranch = GenericWebhookConfigSchema.safeParse({
      autoApprove: false,
      branches: [
        {
          condition: 'Paid user issue',
          id: 'br_paid',
          targets: [
            { channelId: 'chn_support', id: 'tg_1' },
            { channelId: 'chn_support', id: 'tg_2' },
          ],
        },
      ],
      topicMode: 'new',
    });
    expect(duplicateInSameBranch.success).toBe(false);

    // Duplicate target ID across different channels within the SAME branch is rejected
    const duplicateTargetIdInSameBranch = GenericWebhookConfigSchema.safeParse({
      autoApprove: false,
      branches: [
        {
          condition: 'Paid user issue',
          id: 'br_paid',
          targets: [
            { channelId: 'chn_support', id: 'tg_same', instructions: 'Custom ticket' },
            { channelId: 'chn_oncall', id: 'tg_same' },
          ],
        },
      ],
      topicMode: 'new',
    });
    expect(duplicateTargetIdInSameBranch.success).toBe(false);

    // Fallback branch cannot carry a condition
    const fallbackWithCondition = GenericWebhookConfigSchema.safeParse({
      autoApprove: false,
      branches: [{ condition: 'Should fail', fallback: true, id: 'br_else', targets: [] }],
      topicMode: 'new',
    });
    expect(fallbackWithCondition.success).toBe(false);

    // Exceeding MAX_INBOUND_WEBHOOK_BRANCHES is rejected
    const tooManyBranches = GenericWebhookConfigSchema.safeParse({
      autoApprove: false,
      branches: Array.from({ length: MAX_INBOUND_WEBHOOK_BRANCHES + 1 }, (_, i) => ({
        condition: `Rule ${i}`,
        id: `br_${i}`,
        targets: [{ channelId: `chn_${i}`, id: `tg_${i}` }],
      })),
      topicMode: 'new',
    });
    expect(tooManyBranches.success).toBe(false);

    const normalized = normalizeGenericWebhookBranches({
      branches: [
        {
          condition: 'Paid user issue',
          id: 'br_1',
          targets: [{ channelId: 'chn_support', id: 'tg_1', instructions: 'Ticket' }],
        },
      ],
    });
    expect(normalized).toEqual([
      {
        condition: 'Paid user issue',
        id: 'br_1',
        targets: [{ channelId: 'chn_support', id: 'tg_1', instructions: 'Ticket' }],
      },
      {
        fallback: true,
        id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
        targets: [],
      },
    ]);
  });

  it('preserves paused legacy destinations with unique target IDs during read-only branch migration', () => {
    const normalizedUnconditional = normalizeGenericWebhookBranches({
      routes: [
        { channelId: 'chn_a', id: 'rt_a' },
        { channelId: 'chn_b', enabled: false, fallback: true, id: 'rt_b' },
      ],
    });
    expect(normalizedUnconditional).toEqual([
      {
        fallback: true,
        id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
        targets: [
          { channelId: 'chn_a', id: 'rt_a' },
          { channelId: 'chn_b', enabled: false, id: 'rt_b' },
        ],
      },
    ]);
    expect(
      resolveWebhookDeliveryPlan({
        config: {
          routes: [
            { channelId: 'chn_a', id: 'rt_a' },
            { channelId: 'chn_b', enabled: false, fallback: true, id: 'rt_b' },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({
      delivery: { channelId: 'chn_a' },
      kind: 'direct',
    });

    const normalizedMixed = normalizeGenericWebhookBranches({
      routes: [
        { channelId: 'chn_c', id: 'rt_c', instructions: 'Urgent alerts' },
        { channelId: 'chn_a', id: 'rt_a' },
        { channelId: 'chn_b', enabled: false, id: 'rt_b' },
      ],
    });
    expect(normalizedMixed).toEqual([
      {
        condition: 'Urgent alerts',
        id: 'rt_c',
        targets: [
          { channelId: 'chn_c', id: 'rt_c' },
          { channelId: 'chn_a', id: 'rt_c_rt_a' },
        ],
      },
      {
        fallback: true,
        id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
        targets: [
          { channelId: 'chn_a', id: 'rt_a' },
          { channelId: 'chn_b', enabled: false, id: 'rt_b' },
        ],
      },
    ]);
    const allTargetIds = normalizedMixed.flatMap((b) => b.targets.map((t) => t.id));
    expect(new Set(allTargetIds).size).toBe(allTargetIds.length);

    expect(
      resolveWebhookDeliveryPlan({
        config: {
          routes: [
            { channelId: 'chn_c', id: 'rt_c', instructions: 'Urgent alerts' },
            { channelId: 'chn_a', id: 'rt_a' },
            { channelId: 'chn_b', enabled: false, id: 'rt_b' },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({
      branches: [
        {
          condition: 'Urgent alerts',
          id: 'rt_c',
          targets: [
            { channelId: 'chn_c', id: 'rt_c' },
            { channelId: 'chn_a', id: 'rt_c_rt_a' },
          ],
        },
        {
          fallback: true,
          id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
          targets: [{ channelId: 'chn_a', id: 'rt_a' }],
        },
      ],
      kind: 'branches',
    });
  });

  it('keeps scanning for the trailing fallback branch when 20 conditional branches reach the limit', () => {
    const twentyConditionals = Array.from({ length: 20 }, (_, i) => ({
      condition: `Rule ${i + 1}`,
      id: `br_${i + 1}`,
      targets: [{ channelId: `chn_${i + 1}`, id: `tg_${i + 1}` }],
    }));
    const normalized = normalizeGenericWebhookBranches({
      branches: [
        ...twentyConditionals,
        {
          condition: 'Extra rule 21',
          id: 'br_21',
          targets: [{ channelId: 'chn_21', id: 'tg_21' }],
        },
        {
          fallback: true,
          id: 'br_else',
          targets: [{ channelId: 'chn_fallback', id: 'tg_fallback' }],
        },
      ],
    });

    expect(normalized).toHaveLength(21);
    expect(normalized.at(-1)).toEqual({
      fallback: true,
      id: 'br_else',
      targets: [{ channelId: 'chn_fallback', id: 'tg_fallback' }],
    });
  });

  it('preserves all 20 legacy conditional routes during compatibility normalization', () => {
    const twentyConditionalRoutes = Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES }, (_, i) => ({
      channelId: `chn_${i + 1}`,
      id: `rt_${i + 1}`,
      instructions: `Condition ${i + 1}`,
    }));
    const plan = resolveWebhookDeliveryPlan({
      config: { routes: twentyConditionalRoutes },
      kind: 'generic',
    });

    expect(plan.kind).toBe('branches');
    if (plan.kind !== 'branches') throw new Error('expected branches');
    const conditionals = plan.branches.filter((b) => !b.fallback);
    expect(conditionals).toHaveLength(20);
    expect(conditionals.at(-1)).toEqual({
      condition: 'Condition 20',
      id: 'rt_20',
      targets: [{ channelId: 'chn_20', id: 'rt_20' }],
    });
    expect(plan.branches.at(-1)).toEqual({
      fallback: true,
      id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
      targets: [],
    });
  });

  it('preserves all 11-20 legacy destinations during compatibility normalization', () => {
    const fifteenAlwaysRoutes = Array.from({ length: 15 }, (_, i) => ({
      channelId: `chn_${i + 1}`,
      id: `rt_${i + 1}`,
    }));
    const plan = resolveWebhookDeliveryPlan({
      config: { routes: fifteenAlwaysRoutes },
      kind: 'generic',
    });

    expect(plan.kind).toBe('branches');
    if (plan.kind !== 'branches') throw new Error('expected branches');
    expect(plan.branches).toHaveLength(1);
    expect(plan.branches[0].targets).toHaveLength(15);
    expect(plan.branches[0].targets.at(-1)).toEqual({
      channelId: 'chn_15',
      id: 'rt_15',
    });
  });

  it('preserves legacy delivery when a duplicate always or fallback route on the same target is paused', () => {
    expect(
      resolveWebhookDeliveryPlan({
        config: {
          delivery: { channelId: 'chn_direct', threadId: 'cht_1' },
          routes: [
            {
              channelId: 'chn_direct',
              enabled: false,
              id: 'rt_always_paused',
              threadId: 'cht_1',
            },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({
      delivery: { channelId: 'chn_direct', threadId: 'cht_1' },
      kind: 'direct',
    });

    expect(
      resolveWebhookDeliveryPlan({
        config: {
          delivery: { channelId: 'chn_direct' },
          routes: [
            {
              channelId: 'chn_direct',
              enabled: false,
              fallback: true,
              id: 'rt_fallback_paused',
            },
          ],
        },
        kind: 'generic',
      }),
    ).toEqual({
      delivery: { channelId: 'chn_direct' },
      kind: 'direct',
    });
  });

  it('snapshots delivery plans for immutable historical delivery outcomes', () => {
    expect(snapshotWebhookDeliveryPlan({ kind: 'topic' })).toBe('topic');
    expect(
      snapshotWebhookDeliveryPlan({ delivery: { channelId: 'chn_direct' }, kind: 'direct' }),
    ).toBe('direct');
    expect(
      snapshotWebhookDeliveryPlan({
        branches: [
          {
            fallback: true,
            id: 'br_else',
            targets: [
              { channelId: 'chn_1', id: 'tg_1' },
              { channelId: 'chn_2', id: 'tg_2' },
            ],
          },
        ],
        kind: 'branches',
      }),
    ).toBe('routes_always');
    expect(
      snapshotWebhookDeliveryPlan({
        branches: [
          {
            condition: 'Only urgent alerts',
            id: 'br_1',
            targets: [{ channelId: 'chn_2', id: 'tg_2' }],
          },
          { fallback: true, id: 'br_else', targets: [] },
        ],
        kind: 'branches',
      }),
    ).toBe('routes_conditional');
    expect(
      snapshotWebhookDeliveryPlan({
        branches: [
          {
            condition: 'Only urgent alerts',
            id: 'br_1',
            targets: [{ channelId: 'chn_2', id: 'tg_2' }],
          },
          {
            fallback: true,
            id: 'br_else',
            targets: [{ channelId: 'chn_1', id: 'tg_1' }],
          },
        ],
        kind: 'branches',
      }),
    ).toBe('routes_fallback');
  });

  it('requires webhook model and provider to be paired in GenericWebhookConfigSchema', () => {
    expect(
      GenericWebhookConfigSchema.safeParse({
        autoApprove: false,
        model: 'gpt-5.4-mini',
        provider: 'openai',
        topicMode: 'new',
      }).success,
    ).toBe(true);

    expect(
      GenericWebhookConfigSchema.safeParse({
        autoApprove: false,
        model: 'gpt-5.4-mini',
        topicMode: 'new',
      }).success,
    ).toBe(false);

    expect(
      GenericWebhookConfigSchema.safeParse({
        autoApprove: false,
        provider: 'openai',
        topicMode: 'new',
      }).success,
    ).toBe(false);
  });
});
