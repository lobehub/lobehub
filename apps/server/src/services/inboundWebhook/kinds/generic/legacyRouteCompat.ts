import type {
  InboundWebhookBranch,
  InboundWebhookBranchInput,
  InboundWebhookBranchTarget,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
  InboundWebhookChannelRouteInput,
} from '@lobechat/types';
import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  LEGACY_DELIVERY_ROUTE_ID,
  MAX_INBOUND_WEBHOOK_BRANCH_TARGETS,
  MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES,
  normalizeGenericWebhookBranches,
} from '@lobechat/types';

import { visibleDeliveryChannels } from '@/business/server/channel/deliveryChannels';
import type { InboundWebhookViewOf } from '@/database/models/inboundWebhook';
import type { LobeChatDatabase } from '@/database/type';

export interface LegacyBranchRouteDeps {
  createError: (code: 'invalid_route' | 'not_found' | 'route_limit', message: string) => Error;
  makeBranchTarget: (
    target: InboundWebhookChannelDelivery,
    options?: { id?: string; instructions?: string },
  ) => InboundWebhookBranchTarget;
  makeRoute: (
    target: InboundWebhookChannelDelivery,
    options?: Omit<InboundWebhookChannelRouteInput, 'channelId' | 'threadId'>,
  ) => InboundWebhookChannelRoute;
  newBranchId: () => string;
  removeBranch: (
    db: LobeChatDatabase,
    row: InboundWebhookViewOf<'generic'>,
    branchId: string,
  ) => Promise<InboundWebhookViewOf<'generic'>>;
  resolveRouteTarget: (
    db: LobeChatDatabase,
    scope: { userId: string; workspaceId?: string },
    agentId: string,
    target: { channelId: string; threadId?: string },
  ) => Promise<InboundWebhookChannelDelivery>;
  sameTarget: (a: InboundWebhookChannelDelivery, b: InboundWebhookChannelDelivery) => boolean;
  saveBranchesConfig: (
    db: LobeChatDatabase,
    row: InboundWebhookViewOf<'generic'>,
    nextBranches: InboundWebhookBranch[],
    autoApprove?: boolean,
  ) => Promise<InboundWebhookViewOf<'generic'>>;
  upsertBranch: (
    db: LobeChatDatabase,
    row: InboundWebhookViewOf<'generic'>,
    input: InboundWebhookBranchInput & { autoApprove?: boolean },
  ) => Promise<{ branch: InboundWebhookBranch; row: InboundWebhookViewOf<'generic'> }>;
}

const MULTI_TARGET_CONFLICT_MESSAGE =
  'This route belongs to a multi-Channel branch; update the branch instead so sibling Channels are not affected.';

export const upsertBranchBackedLegacyRoute = async (
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  input: InboundWebhookChannelRouteInput & { autoApprove?: boolean },
  deps: LegacyBranchRouteDeps,
): Promise<{ route: InboundWebhookChannelRoute; row: InboundWebhookViewOf<'generic'> }> => {
  const {
    createError,
    makeBranchTarget,
    makeRoute,
    newBranchId,
    resolveRouteTarget,
    sameTarget,
    saveBranchesConfig,
    upsertBranch,
  } = deps;
  const multiTargetConflict = () => createError('invalid_route', MULTI_TARGET_CONFLICT_MESSAGE);
  const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const checked = await resolveRouteTarget(db, scope, row.agentId, {
    channelId: input.channelId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
  });
  const existing = normalizeGenericWebhookBranches(row.config);
  const elseBranch = existing.find((b) => b.fallback)!;

  if (input.id) {
    const elseTargetIdx = elseBranch.targets.findIndex((t) => t.id === input.id);
    if (input.id === elseBranch.id || elseTargetIdx >= 0) {
      if (elseBranch.targets.length > 1) {
        if (elseTargetIdx === -1) throw multiTargetConflict();
        if (input.enabled !== undefined && input.enabled !== (elseBranch.enabled !== false))
          throw multiTargetConflict();
        const currentTarget = elseBranch.targets[elseTargetIdx];
        if (!input.fallback && input.instructions?.trim() && !currentTarget.instructions)
          throw multiTargetConflict();
        if (elseBranch.targets.some((t, i) => i !== elseTargetIdx && sameTarget(t, checked)))
          throw createError(
            'invalid_route',
            'Another target in this branch already posts to this Channel or Thread.',
          );
        const nextInstructions = input.fallback
          ? undefined
          : input.instructions === undefined
            ? currentTarget.instructions
            : input.instructions.trim() || undefined;
        const nextTargets = elseBranch.targets.map((t, i) =>
          i === elseTargetIdx
            ? makeBranchTarget(checked, { id: currentTarget.id, instructions: nextInstructions })
            : t,
        );
        const { branch, row: updated } = await upsertBranch(db, row, {
          autoApprove: input.autoApprove,
          enabled: elseBranch.enabled !== false,
          fallback: true,
          id: elseBranch.id,
          targets: nextTargets,
        });
        const saved = branch.targets.find((t) => t.id === currentTarget.id)!;
        return {
          route: makeRoute(checked, {
            enabled: branch.enabled !== false,
            fallback: !saved.instructions,
            id: saved.id,
            instructions: saved.instructions,
          }),
          row: updated,
        };
      }

      const singleTarget = elseBranch.targets[0];
      const nextCondition = !input.fallback ? input.instructions?.trim() : undefined;
      if (nextCondition && !singleTarget?.instructions) {
        const conditionals = existing.filter((b) => !b.fallback);
        if (conditionals.length >= MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES)
          throw createError(
            'route_limit',
            `A webhook can have at most ${MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES} conditional branches.`,
          );
        const enabled = input.enabled ?? elseBranch.enabled !== false;
        const convertedBranch: InboundWebhookBranch = {
          condition: nextCondition,
          ...(enabled === false ? { enabled: false } : {}),
          id: newBranchId(),
          targets: [makeBranchTarget(checked, { id: singleTarget?.id })],
        };
        const clearedElse: InboundWebhookBranch = {
          fallback: true,
          id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
          targets: [],
        };
        const updated = await saveBranchesConfig(
          db,
          row,
          [...conditionals, convertedBranch, clearedElse],
          input.autoApprove,
        );
        return {
          route: makeRoute(checked, {
            enabled: convertedBranch.enabled !== false,
            id: convertedBranch.id,
            instructions: convertedBranch.condition,
          }),
          row: updated,
        };
      }

      const nextInstructions = input.fallback
        ? undefined
        : input.instructions === undefined
          ? singleTarget?.instructions
          : input.instructions.trim() || undefined;
      const { branch, row: updated } = await upsertBranch(db, row, {
        autoApprove: input.autoApprove,
        enabled: input.enabled ?? elseBranch.enabled !== false,
        fallback: true,
        id: elseBranch.id,
        targets: [
          makeBranchTarget(checked, { id: singleTarget?.id, instructions: nextInstructions }),
        ],
      });
      const saved = branch.targets[0]!;
      return {
        route: makeRoute(checked, {
          enabled: branch.enabled !== false,
          fallback: !saved.instructions,
          id: saved.id,
          instructions: saved.instructions,
        }),
        row: updated,
      };
    }

    const condBranch = existing.find(
      (b) => !b.fallback && (b.id === input.id || b.targets.some((t) => t.id === input.id)),
    );
    if (!condBranch) throw createError('not_found', 'Route not found.');

    const targetIdx = condBranch.targets.findIndex((t) => t.id === input.id);
    if (condBranch.targets.length > 1) {
      if (targetIdx === -1) throw multiTargetConflict();
      const selectedTarget = condBranch.targets[targetIdx];
      const combined = [condBranch.condition?.trim(), selectedTarget.instructions?.trim()]
        .filter(Boolean)
        .join('\n');
      const trimmed = input.instructions?.trim();
      const sameRule =
        !input.fallback &&
        (input.instructions === undefined ||
          trimmed === condBranch.condition?.trim() ||
          trimmed === combined);
      if (
        !sameRule ||
        (input.enabled !== undefined && input.enabled !== (condBranch.enabled !== false))
      )
        throw multiTargetConflict();
      if (condBranch.targets.some((t, i) => i !== targetIdx && sameTarget(t, checked)))
        throw createError(
          'invalid_route',
          'Another target in this branch already posts to this Channel or Thread.',
        );
      const preservedInstructions =
        input.instructions === undefined || trimmed === combined
          ? selectedTarget.instructions
          : undefined;
      const nextTargets = condBranch.targets.map((t, i) =>
        i === targetIdx
          ? makeBranchTarget(checked, {
              id: selectedTarget.id,
              instructions: preservedInstructions,
            })
          : t,
      );
      const { branch, row: updated } = await upsertBranch(db, row, {
        autoApprove: input.autoApprove,
        condition: condBranch.condition,
        enabled: condBranch.enabled !== false,
        id: condBranch.id,
        targets: nextTargets,
      });
      const saved = branch.targets.find((t) => t.id === selectedTarget.id)!;
      const routeInstructions = [branch.condition?.trim(), saved.instructions?.trim()]
        .filter(Boolean)
        .join('\n');
      return {
        route: makeRoute(checked, {
          enabled: branch.enabled !== false,
          id: saved.id,
          instructions: routeInstructions,
        }),
        row: updated,
      };
    }

    const onlyTarget = condBranch.targets[0];
    if (
      Boolean(input.fallback) ||
      (input.instructions !== undefined && !input.instructions.trim())
    ) {
      const elseIdx = elseBranch.targets.findIndex((t) => sameTarget(t, checked));
      const nextElseTargets =
        elseIdx >= 0
          ? elseBranch.targets.map((t, i) =>
              i === elseIdx
                ? makeBranchTarget(checked, { id: t.id, instructions: t.instructions })
                : t,
            )
          : [...elseBranch.targets, makeBranchTarget(checked, { id: onlyTarget?.id })];
      if (nextElseTargets.length > MAX_INBOUND_WEBHOOK_BRANCH_TARGETS)
        throw createError(
          'route_limit',
          `A branch can have at most ${MAX_INBOUND_WEBHOOK_BRANCH_TARGETS} parallel Channel targets.`,
        );
      const nextElseEnabled = input.enabled ?? elseBranch.enabled !== false;
      const nextElseBranch: InboundWebhookBranch = {
        ...(nextElseEnabled === false ? { enabled: false } : {}),
        fallback: true,
        id:
          elseBranch.id !== LEGACY_DELIVERY_ROUTE_ID
            ? elseBranch.id
            : DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
        targets: nextElseTargets,
      };
      const remainingConditionals = existing.filter((b) => !b.fallback && b.id !== condBranch.id);
      const updated = await saveBranchesConfig(
        db,
        row,
        [...remainingConditionals, nextElseBranch],
        input.autoApprove,
      );
      const saved = nextElseTargets.find((t) => sameTarget(t, checked))!;
      return {
        route: makeRoute(checked, {
          enabled: nextElseBranch.enabled !== false,
          fallback: !saved.instructions,
          id: saved.id,
          instructions: saved.instructions,
        }),
        row: updated,
      };
    }

    const condition =
      input.instructions === undefined ? condBranch.condition : input.instructions.trim();
    if (!condition)
      throw createError('invalid_route', 'A conditional branch requires a condition.');
    const preservedInstructions =
      input.instructions === undefined ? onlyTarget?.instructions : undefined;
    const { branch, row: updated } = await upsertBranch(db, row, {
      autoApprove: input.autoApprove,
      condition,
      enabled: input.enabled ?? condBranch.enabled !== false,
      id: condBranch.id,
      targets: [
        {
          channelId: checked.channelId,
          id: onlyTarget?.id,
          instructions: preservedInstructions,
          threadId: checked.threadId,
        },
      ],
    });
    const savedOnly = branch.targets[0];
    const routeInstructions = [branch.condition?.trim(), savedOnly?.instructions?.trim()]
      .filter(Boolean)
      .join('\n');
    return {
      route: makeRoute(checked, {
        enabled: branch.enabled !== false,
        id: branch.id,
        instructions: routeInstructions,
      }),
      row: updated,
    };
  }

  const isUnconditionalOrFallback = Boolean(input.fallback) || !input.instructions?.trim();
  if (isUnconditionalOrFallback) {
    const targetIdx = elseBranch.targets.findIndex((t) => sameTarget(t, checked));
    const nextTargets =
      targetIdx >= 0
        ? elseBranch.targets.map((t, i) =>
            i === targetIdx
              ? makeBranchTarget(checked, { id: t.id, instructions: t.instructions })
              : t,
          )
        : [...elseBranch.targets, makeBranchTarget(checked)];
    const { branch, row: updated } = await upsertBranch(db, row, {
      autoApprove: input.autoApprove,
      enabled: input.enabled ?? elseBranch.enabled !== false,
      fallback: true,
      id: elseBranch.id,
      targets: nextTargets,
    });
    const savedTarget = branch.targets.find((t) => sameTarget(t, checked))!;
    return {
      route: makeRoute(checked, {
        enabled: branch.enabled !== false,
        fallback: !savedTarget.instructions,
        id: savedTarget.id,
        instructions: savedTarget.instructions,
      }),
      row: updated,
    };
  }

  const existingCond = existing.find(
    (b) => !b.fallback && b.targets.length === 1 && sameTarget(b.targets[0], checked),
  );
  const condition = input.instructions!.trim();
  const { branch, row: updated } = await upsertBranch(db, row, {
    autoApprove: input.autoApprove,
    condition,
    enabled: input.enabled ?? (existingCond ? existingCond.enabled !== false : true),
    id: existingCond?.id,
    targets: [
      {
        channelId: checked.channelId,
        id: existingCond?.targets[0]?.id,
        threadId: checked.threadId,
      },
    ],
  });
  return {
    route: makeRoute(checked, {
      enabled: branch.enabled !== false,
      id: branch.id,
      instructions: branch.condition,
    }),
    row: updated,
  };
};

export const removeBranchBackedLegacyRoute = async (
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  selector: { channelId?: string; routeId?: string; threadId?: string },
  deps: Pick<
    LegacyBranchRouteDeps,
    'createError' | 'removeBranch' | 'sameTarget' | 'saveBranchesConfig' | 'upsertBranch'
  >,
): Promise<InboundWebhookViewOf<'generic'>> => {
  const { createError, removeBranch, sameTarget, saveBranchesConfig, upsertBranch } = deps;
  const existing = normalizeGenericWebhookBranches(row.config);

  if (selector.routeId) {
    const ownerBranch = existing.find((b) => b.targets.some((t) => t.id === selector.routeId));
    if (ownerBranch) {
      const remainingTargets = ownerBranch.targets.filter((t) => t.id !== selector.routeId);
      if (!ownerBranch.fallback && remainingTargets.length === 0)
        return removeBranch(db, row, ownerBranch.id);
      const { row: updated } = await upsertBranch(db, row, {
        condition: ownerBranch.condition,
        enabled: ownerBranch.enabled !== false,
        fallback: ownerBranch.fallback,
        id: ownerBranch.id,
        targets: remainingTargets,
      });
      return updated;
    }
    const byBranch = existing.find((b) => b.id === selector.routeId);
    if (!byBranch) throw createError('not_found', 'Route not found.');
    if (byBranch.targets.length > 1)
      throw createError('invalid_route', MULTI_TARGET_CONFLICT_MESSAGE);
    return removeBranch(db, row, byBranch.id);
  }

  let targetChannelId = selector.channelId;
  if (targetChannelId === INBOUND_WEBHOOK_DIRECT_CHANNEL) {
    const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
    const allChannels = [...new Set(existing.flatMap((b) => b.targets.map((t) => t.channelId)))];
    const visible = await visibleDeliveryChannels(db, scope, allChannels);
    targetChannelId = allChannels.find((id) => visible.get(id)?.isDirect);
  }
  if (!targetChannelId) throw createError('not_found', 'Route not found.');
  const targetRef = { channelId: targetChannelId, threadId: selector.threadId };
  let changed = false;
  const nextBranches: InboundWebhookBranch[] = [];
  for (const branch of existing) {
    const filtered = branch.targets.filter((t) => !sameTarget(t, targetRef));
    if (filtered.length !== branch.targets.length) changed = true;
    if (!branch.fallback && branch.targets.length > 0 && filtered.length === 0) continue;
    nextBranches.push({ ...branch, targets: filtered });
  }
  if (!changed) throw createError('not_found', 'Route not found.');
  return saveBranchesConfig(db, row, nextBranches);
};
