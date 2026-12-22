import { hasApiKeyScope, isFullAccessApiKey } from '@lobechat/const/apiKeyScope';
import { MAX_DISMISSED_CARD_KEY_LENGTH, MAX_DISMISSED_CARDS } from '@lobechat/const/dismissedCards';
import { MAX_ISLAND_DISMISSALS } from '@lobechat/const/goal';
import type { UserSettings } from '@lobechat/types';
import {
  HETERO_PERMISSION_MODES,
  NotificationSettingsSchema,
  PERSONAL_SYSTEM_AGENT_KEYS,
  UserPreferenceSchema,
  UserSettingsSchema,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { RbacModel } from '@/database/models/rbac';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { userProcedure } from './procedures';

const OWNER_SETTING_KEYS = ['defaultAgent', 'image', 'memory', 'systemAgent', 'tts'] as const;

const MEMBER_SETTING_KEYS = ['tool'] as const;

const WORKSPACE_UPDATE_PERMISSION = 'workspace:update:all';

const WORKSPACE_CONTENT_PERMISSIONS = ['agent:update:all', 'agent:update:owner'] as const;

/** Only which sections are present matters to the gate, not their shape. */
type SettingsSections = Partial<Record<keyof UserSettings, unknown>>;

const hasOwnerSettingChange = (input: SettingsSections) =>
  OWNER_SETTING_KEYS.some((key) => input[key] !== undefined);

const hasMemberSettingChange = (input: SettingsSections) =>
  MEMBER_SETTING_KEYS.some((key) => input[key] !== undefined);

/**
 * Inside a workspace, owner-level settings (default agent, system agent, …)
 * need `workspace:update` and member-level ones need agent update rights.
 * Shared by `updateSettings` and the REST `PATCH /users/me/settings`.
 */
export const assertCanUpdateWorkspaceSettings = async (
  ctx: { serverDB: LobeChatDatabase; userId: string; workspaceId?: string | null },
  input: SettingsSections,
) => {
  if (!ctx.workspaceId || !(hasOwnerSettingChange(input) || hasMemberSettingChange(input))) return;

  const rbac = new RbacModel(ctx.serverDB, ctx.userId);
  const allowed = hasOwnerSettingChange(input)
    ? await rbac.hasPermission(WORKSPACE_UPDATE_PERMISSION, { workspaceId: ctx.workspaceId })
    : await rbac.hasAnyPermission([...WORKSPACE_CONTENT_PERMISSIONS], {
        workspaceId: ctx.workspaceId,
      });

  if (!allowed) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'You do not have permission to perform this action.',
    });
  }
};

export const settingsRouter = router({
  /**
   * Record cards the user closed for good (a delivered Coding Plan's card, say), so every client
   * of the account stops showing them; clients read them back from `preference.dismissedCards`.
   * Append-only, so it never takes the whole preference. Returns the stored list.
   */
  addDismissedCards: userProcedure
    .input(
      z.object({
        keys: z
          .array(z.string().min(1).max(MAX_DISMISSED_CARD_KEY_LENGTH))
          .min(1)
          .max(MAX_DISMISSED_CARDS),
      }),
    )
    .mutation(async ({ ctx, input }) => ctx.userModel.addDismissedCards(input.keys)),
  /**
   * Record goal asks the user waved off the approval island. Kept server-side
   * so every client of the account stops showing them; the goal island reads
   * leave these keys out. Append-only, so it never takes the whole preference.
   */
  addIslandDismissals: userProcedure
    .input(
      z.object({ keys: z.array(z.string().min(1).max(512)).min(1).max(MAX_ISLAND_DISMISSALS) }),
    )
    .mutation(async ({ ctx, input }) => ctx.userModel.addIslandDismissals(input.keys)),
  getNotificationSettings: userProcedure.query(async ({ ctx }) => {
    return ctx.userModel.getNotificationSetting();
  }),
  resetSettings: userProcedure.mutation(async ({ ctx }) => {
    return ctx.userModel.deleteSetting();
  }),
  /**
   * Patch personal notification settings server-side. Unlike `updateSettings`,
   * which replaces the whole `notification` column, this merges the patch so a
   * caller can flip one switch without first loading every other toggle.
   * Personal, like the rest of `notification`: no workspace gate.
   */
  updateNotificationSettings: userProcedure
    .input(NotificationSettingsSchema)
    .mutation(async ({ ctx, input }) => {
      return ctx.userModel.mergeNotificationSetting(input);
    }),
  updatePreference: userProcedure.input(UserPreferenceSchema).mutation(async ({ ctx, input }) => {
    return ctx.userModel.updatePreference(input);
  }),
  /**
   * Star or unstar a model of the model switch panel. Its own mutation for the same reasons as
   * `setWorktreeModeDir` below: `updatePreference` deep-merges arrays by index, and the cap
   * must be applied against the stored copy.
   */
  setFavoriteModel: userProcedure
    .input(
      z.object({
        favorite: z.boolean(),
        model: z.string().min(1).max(512),
        provider: z.string().min(1).max(512),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      ctx.userModel.setFavoriteModel(
        { model: input.model, provider: input.provider },
        input.favorite,
      ),
    ),
  /**
   * Personal-mode "New worktree" switch for one directory. Its own mutation:
   * `updatePreference` deep-merges arrays by index, and the list's cap must be
   * applied against the stored copy, not a client's.
   */
  setWorktreeModeDir: userProcedure
    .input(z.object({ enabled: z.boolean(), key: z.string().min(1).max(4096) }))
    .mutation(async ({ ctx, input }) => ctx.userModel.setWorktreeModeDir(input.key, input.enabled)),
  /** Personal-mode Codex Plan switch remembered for one directory. */
  setHeteroPlanModeDir: userProcedure
    .input(z.object({ enabled: z.boolean(), key: z.string().min(1).max(4096) }))
    .mutation(async ({ ctx, input }) =>
      ctx.userModel.setHeteroPlanModeDir(input.key, input.enabled),
    ),
  /** Personal-mode Claude Code permission mode remembered for one directory. */
  setHeteroPermissionModeDir: userProcedure
    .input(z.object({ key: z.string().min(1).max(4096), mode: z.enum(HETERO_PERMISSION_MODES) }))
    .mutation(async ({ ctx, input }) =>
      ctx.userModel.setHeteroPermissionModeDir(input.key, input.mode),
    ),
  /**
   * Personal chat-assist preferences (follow-up chips, input completion). They
   * act on the caller's own chat surface, so — unlike the rest of
   * `systemAgent` — no workspace permission gates them, and they patch only
   * their own entry instead of rewriting the whole column.
   */
  updatePersonalSystemAgent: userProcedure
    .input(
      z
        .object({
          key: z.enum(PERSONAL_SYSTEM_AGENT_KEYS),
          value: z
            .object({
              enabled: z.boolean().optional(),
              model: z.string().trim().min(1).max(256).optional(),
              provider: z.string().trim().min(1).max(256).optional(),
            })
            .strict(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.userModel.mergeSystemAgentItemSetting(input.key, input.value);
    }),
  updateSettings: userProcedure.input(UserSettingsSchema).mutation(async ({ ctx, input }) => {
    const { keyVaults, ...res } = input as Partial<UserSettings>;
    // presence, not truthiness: `keyVaults: null` is an explicit credential clear
    const hasKeyVaultsUpdate = 'keyVaults' in (input as Partial<UserSettings>);

    // credential-bearing settings: `keyVaults` holds provider/tool credentials,
    // `market` holds Marketplace OAuth access/refresh tokens. A restricted key
    // needs `model:write` on top of the namespace's `user:write` to touch (or
    // clear) either; full-access keys pass through.
    const touchedCredentialFields = ['keyVaults', 'market'].filter(
      (field) => field in (input as Partial<UserSettings>),
    );
    if (
      touchedCredentialFields.length > 0 &&
      ctx.apiKeyScopes !== undefined &&
      !isFullAccessApiKey(ctx.apiKeyScopes) &&
      !hasApiKeyScope(ctx.apiKeyScopes, 'model:write')
    ) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `This API key cannot update credential settings ('${touchedCredentialFields.join("', '")}'): missing required scope 'model:write'.`,
      });
    }

    await assertCanUpdateWorkspaceSettings(ctx, res);

    // Encrypt keyVaults; only touch the column when the caller sent the field,
    // so a settings update without `keyVaults` no longer clears stored creds
    const nextValue: Record<string, unknown> = { ...res };

    if (hasKeyVaultsUpdate) {
      let encryptedKeyVaults: string | null = null;

      if (keyVaults) {
        // TODO: better to add a validation
        const data = JSON.stringify(keyVaults);
        const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();

        encryptedKeyVaults = await gateKeeper.encrypt(data);
      }

      nextValue.keyVaults = encryptedKeyVaults;
    }

    return ctx.userModel.updateSetting(nextValue);
  }),
  updateToolIntervention: userProcedure
    .input(
      z
        .object({
          appendAllowList: z.array(z.string().trim().min(1).max(256)).max(64).optional(),
          approvalMode: z.enum(['auto-run', 'allow-list', 'manual']).optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      // `tool` is a member-scope workspace setting — same RBAC gate as updateSettings
      if (ctx.workspaceId) {
        const rbac = new RbacModel(ctx.serverDB, ctx.userId);
        const allowed = await rbac.hasAnyPermission([...WORKSPACE_CONTENT_PERMISSIONS], {
          workspaceId: ctx.workspaceId,
        });

        if (!allowed) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'You do not have permission to perform this action.',
          });
        }
      }

      // Server-side merge on the `tool` column: each browser tab fetches user
      // state once and can hold hours-stale settings, so a whole-column `tool`
      // replace built from client memory clobbers changes made from other tabs
      // (e.g. reverts approvalMode). The model merges atomically in one SQL
      // statement, so even two concurrent calls cannot drop each other's change.
      return ctx.userModel.mergeToolInterventionSetting(input);
    }),
  updateToolChannels: userProcedure
    .input(
      z
        .object({
          crawlerImpls: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
          searchProviders: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      // `tool` is a member-scope workspace setting — same RBAC gate as updateSettings
      if (ctx.workspaceId) {
        const rbac = new RbacModel(ctx.serverDB, ctx.userId);
        const allowed = await rbac.hasAnyPermission([...WORKSPACE_CONTENT_PERMISSIONS], {
          workspaceId: ctx.workspaceId,
        });

        if (!allowed) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'You do not have permission to perform this action.',
          });
        }
      }

      // Patch only the channel keys atomically — a whole-column `tool` write
      // built from a stale tab snapshot would revert other tool settings.
      return ctx.userModel.replaceToolChannelsSetting(input);
    }),
  updateUninstalledBuiltinTools: userProcedure
    .input(
      z
        .object({
          uninstalledBuiltinTools: z.array(z.string().trim().min(1).max(256)).max(256),
          // The client pins the scope it computed the list for. Deriving the slot
          // from the request's dynamic workspace header instead would let a
          // workspace switch during the action write scope A's list into scope B.
          workspaceId: z.string().trim().min(1).max(128).nullable(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      // `tool` is a member-scope workspace setting — same RBAC gate as
      // updateSettings, checked against the TARGET workspace slot
      if (input.workspaceId) {
        const rbac = new RbacModel(ctx.serverDB, ctx.userId);
        const allowed = await rbac.hasAnyPermission([...WORKSPACE_CONTENT_PERMISSIONS], {
          workspaceId: input.workspaceId,
        });

        if (!allowed) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'You do not have permission to perform this action.',
          });
        }
      }

      // The model patches only the pinned scope's slot atomically — a
      // whole-column write built from a client snapshot would race with
      // concurrent tool-column writers (e.g. an approvalMode change) and could
      // revert them.
      return ctx.userModel.replaceUninstalledBuiltinToolsSetting({
        uninstalledBuiltinTools: input.uninstalledBuiltinTools,
        workspaceId: input.workspaceId,
      });
    }),
});
