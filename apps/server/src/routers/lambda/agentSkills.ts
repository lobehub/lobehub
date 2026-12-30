import type { SkillManifest, SkillPackage } from '@lobechat/types';
import { SKILL_VISIBILITY, skillManifestSchema } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { extractMarkdownH1Title } from '@/database/models/agentDocuments/filename';
import { AgentSkillModel } from '@/database/models/agentSkill';
import {
  AgentSkillRegistryModel,
  type SkillVersionSummary,
} from '@/database/models/agentSkillRegistry';
import { FileModel } from '@/database/models/file';
import { AgentSkillDeletionRepository } from '@/database/repositories/agentSkillDeletion';
import { router } from '@/libs/trpc/lambda';
import { resolveMarketUserContext, serverDatabase } from '@/libs/trpc/lambda/middleware';
import { listBusinessSkillManifests } from '@/server/services/businessConnectorSkills';
import { FileService } from '@/server/services/file';
import { MarketService } from '@/server/services/market';
import {
  ensureMarketSkills,
  ensureMarketSkillsInputSchema,
  SkillImporter,
  SkillImportError,
  SkillManifestError,
  SkillParseError,
  SkillResourceError,
  SkillResourceService,
} from '@/server/services/skill';
import { resolveVaultGitHubToken, workspaceOwned } from '@/server/services/skill/vaultGitHubToken';
import { resolveSkillZipUrl } from '@/server/services/skill/zipMaterializer';
import { releaseSkillZips } from '@/server/services/skill/zipStorage';
import { renderSkillIndexContent } from '@/server/services/skillManagement/frontmatter';
import { SkillRegistryError, SkillRegistryService } from '@/server/services/skillRegistry';
import { toReadableVersionNote } from '@/server/services/skillRegistry/versionNote';

import { assertWorkspaceRowManageable } from './_helpers/assertWorkspaceRowManageable';

// ===== Error Handling =====

const skillImportErrorToTRPCCode = (
  code: SkillImportError['code'],
):
  | 'CONFLICT'
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'INTERNAL_SERVER_ERROR'
  | 'FORBIDDEN'
  | 'PRECONDITION_FAILED' => {
  switch (code) {
    case 'CONNECT_GITHUB': {
      return 'PRECONDITION_FAILED';
    }

    case 'GITHUB_ACCESS':
    case 'NOT_FOUND':
    case 'FILE_NOT_FOUND': {
      return 'NOT_FOUND';
    }

    case 'CONFLICT': {
      return 'CONFLICT';
    }

    case 'FORBIDDEN': {
      return 'FORBIDDEN';
    }

    case 'DOWNLOAD_FAILED': {
      return 'INTERNAL_SERVER_ERROR';
    }

    default: {
      return 'BAD_REQUEST';
    }
  }
};

const handleSkillImportError = (error: unknown): never => {
  // A package the caller or the market supplies that cannot be read is the
  // caller's input, not a server fault: a corrupt / non-ZIP archive or a missing
  // SKILL.md is a 400, a SKILL.md whose frontmatter fails validation a 422.
  if (error instanceof SkillParseError) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
  }
  if (error instanceof SkillManifestError) {
    throw new TRPCError({ code: 'UNPROCESSABLE_CONTENT', message: error.message });
  }
  if (error instanceof SkillImportError) {
    throw new TRPCError({
      code: skillImportErrorToTRPCCode(error.code),
      message: error.message,
    });
  }
  throw error;
};

const skillRegistryErrorToTRPCCode = (
  code: SkillRegistryError['code'],
): 'BAD_REQUEST' | 'CONFLICT' | 'FORBIDDEN' | 'NOT_FOUND' => {
  switch (code) {
    // In a workspace, changing (or promoting) the agent's own skills takes
    // edit access to the agent.
    case 'FORBIDDEN': {
      return 'FORBIDDEN';
    }
    case 'AGENT_NOT_FOUND':
    case 'NOT_FOUND': {
      return 'NOT_FOUND';
    }
    case 'IN_USE':
    case 'NAME_TAKEN':
    case 'STALE': {
      return 'CONFLICT';
    }
    default: {
      return 'BAD_REQUEST';
    }
  }
};

const handleSkillRegistryError = (error: unknown): never => {
  if (error instanceof SkillRegistryError) {
    throw new TRPCError({
      cause: error,
      code: skillRegistryErrorToTRPCCode(error.code),
      message: error.message,
    });
  }
  throw error;
};

/**
 * The full `SKILL.md` of a registry skill: the row keeps the body and the
 * description apart, the viewer reads them as one file. Falls back to the body
 * alone for a row whose name or description no longer renders.
 */
const toSkillMarkdown = (skill: { content: string | null; description: string; name: string }) => {
  const body = skill.content ?? '';
  try {
    return renderSkillIndexContent({
      bodyMarkdown: body,
      description: skill.description,
      name: skill.name,
    });
  } catch {
    return body;
  }
};

// ===== Procedures with Context =====

// Reads: workspace-aware, any member can read. In personal mode the request
// runs without workspace context (legacy behavior preserved).
const skillProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const workspaceId = ctx.workspaceId ?? undefined;
  const skillModel = new AgentSkillModel(ctx.serverDB, ctx.userId, workspaceId);

  const githubProxy: MarketService['proxyOAuthRequest'] = async (request) => {
    const { marketAccessToken, marketUserInfo } = await resolveMarketUserContext(ctx);
    const market = new MarketService({
      // Keep the workspace claim on trusted requests and personal bearer tokens in personal mode.
      accessToken: workspaceId ? undefined : (marketAccessToken ?? ctx.marketAccessToken),
      userInfo: marketUserInfo,
    });
    return market.proxyOAuthRequest(request);
  };

  // Read lazily: only a repository the anonymous request cannot read asks the Vault.
  const githubToken = async () => {
    const { marketAccessToken, marketUserInfo } = await resolveMarketUserContext(ctx);
    const market = new MarketService({
      accessToken: marketAccessToken ?? ctx.marketAccessToken,
      userInfo: marketUserInfo,
    }).market;
    return resolveVaultGitHubToken([
      market.creds,
      ...(workspaceId ? [workspaceOwned(market.organizations.creds({ workspaceId }))] : []),
    ]);
  };

  return opts.next({
    ctx: {
      githubProxy,
      githubToken,
      fileModel: new FileModel(ctx.serverDB, ctx.userId, workspaceId),
      fileService: new FileService(ctx.serverDB, ctx.userId, workspaceId),
      marketService: new MarketService({ userInfo: { userId: ctx.userId } }),
      skillImporter: new SkillImporter(ctx.serverDB, ctx.userId, workspaceId, {
        githubProxy,
        githubToken,
      }),
      skillModel,
    },
  });
});

// Writes: workspace mode goes through RBAC (`agent:update:all | :owner`),
// gating viewers out while letting members and owners install/edit skills.
// Personal mode is unrestricted (middleware passes through when no
// workspaceId). Replaces the legacy `requireWorkspaceRoleWhenScoped('owner')`
// which was overly restrictive (member should be able to manage skills they
// own, per the role-permission matrix in @lobechat/const/rbac).
const skillWriteProcedure = skillProcedure
  .use(withScopedPermission('agent:update'))
  // Rebuild the importer AFTER the RBAC middleware so it sees the resolved
  // workspaceRole — the base-procedure instance is constructed before the
  // role exists on ctx and would wrongly block owners in assertCanOverwrite.
  .use(async (opts) => {
    const { ctx } = opts;
    return opts.next({
      ctx: {
        skillImporter: new SkillImporter(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined, {
          githubProxy: ctx.githubProxy,
          githubToken: ctx.githubToken,
          workspaceRole: (ctx as { workspaceRole?: string }).workspaceRole,
        }),
      },
    });
  });

// An agent's own skills (`owner_agent_id` set) live in the registry, outside
// the library the procedures above read. The RBAC gate on writes only admits
// the role; SkillRegistryService additionally requires edit access to the
// agent itself and throws FORBIDDEN.
const agentOwnedSkillProcedure = skillProcedure.use(async (opts) => {
  const { ctx } = opts;
  return opts.next({
    ctx: {
      skillRegistryService: new SkillRegistryService(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ),
    },
  });
});

const agentOwnedSkillWriteProcedure = agentOwnedSkillProcedure.use(
  withScopedPermission('agent:update'),
);

const toVersionView = ({ createdAt, id, note, origin, summary, version }: SkillVersionSummary) => ({
  createdAt,
  id,
  // What people read: clients show `note`, so the summary takes its place.
  note: summary || toReadableVersionNote(note),
  origin,
  version,
});

/**
 * A library skill the caller may take out of the library: in a workspace, one
 * they added or, for an owner, any — the rule for deleting it.
 */
const libraryToAgentProcedure = agentOwnedSkillWriteProcedure
  .input(z.object({ agentId: z.string(), id: z.string() }))
  .use(async ({ ctx, input, next }) => {
    const librarySkill = await ctx.skillModel.findById(input.id);
    if (!librarySkill) throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });
    assertWorkspaceRowManageable(ctx, librarySkill.userId, 'skill');
    return next({ ctx: { librarySkill } });
  });

const skillResourceProcedure = skillProcedure.use(async (opts) => {
  const { ctx } = opts;

  return opts.next({
    ctx: {
      // workspace-audit: intentionally personal-scoped (no workspaceId). This service
      // only reads skill resource files by content hash (global, deduplicated files),
      // never runs a per-workspace row query, so workspace scoping is a no-op here.
      skillResourceService: new SkillResourceService(ctx.serverDB, ctx.userId),
    },
  });
});

// ===== Input Schemas =====

const createSkillSchema = z.object({
  content: z.string(),
  description: z.string().min(1),
  identifier: z.string().optional(),
  name: z.string().min(1),
});

const updateSkillSchema = z.object({
  content: z.string().optional(),
  id: z.string(),
  // All metadata should be passed through manifest
  manifest: skillManifestSchema.partial().optional(),
});

// ===== Router =====

export const agentSkillsRouter = router({
  // ===== Create =====

  create: skillWriteProcedure.input(createSkillSchema).mutation(async ({ ctx, input }) => {
    try {
      return await ctx.skillImporter.createUserSkill(input);
    } catch (error) {
      handleSkillImportError(error);
    }
  }),

  // ===== Delete =====

  delete: skillWriteProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const target = await ctx.skillModel.findById(input.id);
      if (!target) {
        // The library reader never sees an agent's own skills; delete one
        // through the registry, which checks the caller manages that agent.
        // Neither kind → `success: false`, so callers stop reporting a delete
        // that removed nothing.
        const registry = new SkillRegistryService(
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId ?? undefined,
        );
        const owned = await registry.locateAgentSkill(input.id).catch((error: unknown) => {
          if (error instanceof SkillRegistryError && error.code === 'NOT_FOUND') return undefined;
          return handleSkillRegistryError(error);
        });
        if (!owned) return { success: false };
        try {
          await registry.deleteAgentSkill(owned.agentId, owned.id);
          return { success: true };
        } catch (error) {
          return handleSkillRegistryError(error);
        }
      }
      assertWorkspaceRowManageable(ctx, target.userId, 'skill');
      const owner = {
        db: ctx.serverDB,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      };
      const { droppedZips, success } = await new AgentSkillDeletionRepository(
        owner.db,
        owner.userId,
        owner.workspaceId,
      ).deleteSkill(input.id);
      await releaseSkillZips(owner, droppedZips);
      return { success };
    }),

  ensureFromMarket: skillWriteProcedure
    .input(ensureMarketSkillsInputSchema)
    .mutation(async ({ ctx, input }) => ensureMarketSkills(input.identifiers, ctx)),

  // ===== Agent-owned skills =====

  /** One of an agent's own skills: its `SKILL.md`, files and version history. */
  getAgentOwned: agentOwnedSkillProcedure
    .input(z.object({ agentId: z.string(), id: z.string() }))
    .query(async ({ ctx, input }) => {
      try {
        const skill = await ctx.skillRegistryService.getAgentSkill(
          input.agentId,
          { id: input.id },
          { includeFiles: true, includeVersions: true },
        );
        return {
          description: skill.description,
          files: skill.files ?? [],
          id: skill.id,
          identifier: skill.identifier,
          latestVersion: skill.latestVersion,
          name: skill.name,
          skillMd: toSkillMarkdown(skill),
          // The readable name the author gave SKILL.md's leading `# ` heading;
          // `name` stays the slug the agent calls the skill by.
          title: extractMarkdownH1Title(skill.content ?? '').title ?? null,
          updatedAt: skill.updatedAt,
          versions: (skill.versions ?? []).map(toVersionView),
        };
      } catch (error) {
        return handleSkillRegistryError(error);
      }
    }),

  /** Deletes one of an agent's own skills, with its version history. */
  deleteAgentOwned: agentOwnedSkillWriteProcedure
    .input(z.object({ agentId: z.string(), id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.skillRegistryService.deleteAgentSkill(input.agentId, input.id);
        return { success: true };
      } catch (error) {
        return handleSkillRegistryError(error);
      }
    }),

  /** Which agent owns a skill, for links that carry only the skill id (`/skills/:id`). */
  locateAgentOwned: agentOwnedSkillProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      try {
        return await ctx.skillRegistryService.locateAgentSkill(input.id);
      } catch (error) {
        return handleSkillRegistryError(error);
      }
    }),

  /** The skills one agent owns, metadata only. */
  listAgentOwned: agentOwnedSkillProcedure
    .input(z.object({ agentId: z.string() }))
    .query(async ({ ctx, input }) => {
      try {
        const skills = await ctx.skillRegistryService.listAgentSkills(input.agentId);
        return skills.map((skill) => ({
          description: skill.description,
          files: Object.keys(skill.resources ?? {}),
          id: skill.id,
          identifier: skill.identifier,
          latestVersion: skill.latestVersion,
          name: skill.name,
          updatedAt: skill.updatedAt,
        }));
      } catch (error) {
        return handleSkillRegistryError(error);
      }
    }),

  /**
   * Every agent-owned skill the caller can see, across agents, with the agent
   * that owns each: the skill page's sidebar lists them grouped by agent.
   */
  listAllAgentOwned: agentOwnedSkillProcedure.query(async ({ ctx }) => {
    try {
      return await ctx.skillRegistryService.listAllAgentSkills();
    } catch (error) {
      return handleSkillRegistryError(error);
    }
  }),

  /** What keeps a library skill from becoming one agent's own; null when nothing does. */
  checkMoveToAgentOwned: libraryToAgentProcedure.query(async ({ ctx, input }) => {
    try {
      return (
        (await ctx.skillRegistryService.checkMoveToAgent(input.agentId, ctx.librarySkill)) ?? null
      );
    } catch (error) {
      return handleSkillRegistryError(error);
    }
  }),

  /**
   * Makes a library skill one agent's own, the reverse of `promoteAgentOwned`:
   * its files and history stay, and it leaves the library. CONFLICT while
   * another agent uses it or the agent has a skill of that name.
   */
  moveToAgentOwned: libraryToAgentProcedure.mutation(async ({ ctx, input }) => {
    try {
      const skill = await ctx.skillRegistryService.moveSkillToAgent(input.agentId, input.id);
      return { id: skill.id, identifier: skill.identifier, name: skill.name };
    } catch (error) {
      return handleSkillRegistryError(error);
    }
  }),

  /**
   * Moves an agent's own skill into the library, turned on for that agent.
   * Visibility is ignored in personal mode, so it is stored private.
   */
  promoteAgentOwned: agentOwnedSkillWriteProcedure
    .input(
      z.object({
        agentId: z.string(),
        id: z.string(),
        visibility: z.enum(SKILL_VISIBILITY),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const skill = await ctx.skillRegistryService.promoteAgentSkill(
          input.agentId,
          input.id,
          ctx.workspaceId ? input.visibility : 'private',
        );
        return { id: skill.id, identifier: skill.identifier, name: skill.name };
      } catch (error) {
        // A library name clash arrives as NAME_TAKEN (CONFLICT); another
        // member's agent as FORBIDDEN.
        return handleSkillRegistryError(error);
      }
    }),

  // ===== Query =====

  getById: skillProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    return ctx.skillModel.findById(input.id);
  }),

  /** The versions a library skill keeps, newest first; none for one written before they existed. */
  listVersions: skillProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    // The library's own read decides who may see it: an agent's own skill is not one of its rows.
    const skill = await ctx.skillModel.findById(input.id);
    if (!skill) throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });

    const registry = new AgentSkillRegistryModel(
      ctx.serverDB,
      ctx.userId,
      ctx.workspaceId ?? undefined,
    );
    return (await registry.listVersions(skill.id)).map(toVersionView);
  }),

  getByIdWithZipUrl: skillProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const skill = await ctx.skillModel.findById(input.id);
      if (!skill) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });
      }

      const resolved = await resolveSkillZipUrl(
        {
          db: ctx.serverDB,
          fileModel: ctx.fileModel,
          fileService: ctx.fileService,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId ?? undefined,
        },
        skill,
      );
      if (!resolved) {
        return { name: skill.name, url: null, zipHash: null };
      }

      return { name: skill.name, url: resolved.fullUrl, zipHash: resolved.zipHash };
    }),

  /** Everything `lh skill pull` needs to write one version to disk. */
  getPackage: skillProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }): Promise<SkillPackage> => {
      const skill = await ctx.skillModel.findById(input.id);
      if (!skill) throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });

      const resolved = await resolveSkillZipUrl(
        {
          db: ctx.serverDB,
          fileModel: ctx.fileModel,
          fileService: ctx.fileService,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId ?? undefined,
        },
        skill,
      );
      return {
        content: skill.content ?? '',
        description: skill.description ?? '',
        id: skill.id,
        manifest: skill.manifest,
        name: skill.name,
        resourcePaths: Object.keys(skill.resources ?? {}),
        version: skill.latestVersion ?? 0,
        zipUrl: resolved?.fullUrl || null,
      };
    }),

  getByIdentifier: skillProcedure
    .input(z.object({ identifier: z.string() }))
    .query(async ({ ctx, input }) => {
      return ctx.skillModel.findByIdentifier(input.identifier);
    }),

  getByName: skillProcedure.input(z.object({ name: z.string() })).query(async ({ ctx, input }) => {
    return ctx.skillModel.findByName(input.name);
  }),

  checkGitHubUpdates: skillProcedure.query(({ ctx }) => ctx.skillImporter.checkGitHubUpdates()),

  applyGitHubUpdate: skillWriteProcedure
    .input(
      z.object({
        id: z.string(),
        commit: z.string().regex(/^[a-f0-9]{40}$/),
        revision: z.string(),
        overwriteLocal: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.skillImporter.applyGitHubUpdate(input).catch(handleSkillImportError),
    ),

  trackLegacyGitHubSkill: skillWriteProcedure
    .input(
      z.object({ id: z.string(), revision: z.string(), ref: z.string().trim().min(1).max(255) }),
    )
    .mutation(({ ctx, input }) =>
      ctx.skillImporter
        .trackLegacyGitHubSkill(input.id, input.revision, input.ref)
        .catch(handleSkillImportError),
    ),

  discoverGitHubSkills: skillWriteProcedure
    .input(z.object({ gitUrl: z.string().url() }))
    .mutation(({ ctx, input }) =>
      ctx.skillImporter.discoverGitHubSkills(input.gitUrl).catch(handleSkillImportError),
    ),

  importGitHubSkills: skillWriteProcedure
    .input(
      z.object({
        commit: z.string().regex(/^[a-f0-9]{40}$/),
        gitUrl: z.string().url(),
        scope: z.string(),
        selections: z
          .array(z.object({ path: z.string(), revision: z.string().nullable() }))
          .min(1)
          .max(200),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.skillImporter.importGitHubSkills(input).catch(handleSkillImportError),
    ),

  importFromGitHub: skillWriteProcedure
    .input(
      z.object({
        branch: z.string().optional(),
        gitUrl: z.string().url(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.skillImporter.importFromGitHub(input);
      } catch (error) {
        handleSkillImportError(error);
      }
    }),

  importFromUrl: skillWriteProcedure
    .input(z.object({ url: z.string().url() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.skillImporter.importFromUrl(input);
      } catch (error) {
        handleSkillImportError(error);
      }
    }),

  importFromZip: skillWriteProcedure
    .input(z.object({ zipFileId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.skillImporter.importFromZip(input);
      } catch (error) {
        handleSkillImportError(error);
      }
    }),

  /** Publishes a package from a folder synced with the library (`lh skill push`). */
  publishPackage: skillWriteProcedure
    .input(
      z.object({
        baseVersion: z.number().int().min(0).optional(),
        force: z.boolean().optional(),
        id: z.string().optional(),
        note: z.string().max(500).optional(),
        zipFileId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.skillImporter.publishPackage(input);
      } catch (error) {
        return handleSkillImportError(error);
      }
    }),

  importFromMarket: skillWriteProcedure
    .input(z.object({ identifier: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        // Get download URL from market service
        const downloadUrl = ctx.marketService.getSkillDownloadUrl(input.identifier);
        // Import using the download URL
        return await ctx.skillImporter.importFromUrl(
          { url: downloadUrl },
          { identifier: input.identifier, source: 'market' },
        );
      } catch (error) {
        handleSkillImportError(error);
      }
    }),

  list: skillProcedure
    .input(
      z
        .object({
          source: z.enum(['builtin', 'market', 'user']).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      if (input?.source) {
        return ctx.skillModel.listBySource(input.source);
      }

      return ctx.skillModel.findAll();
    }),

  /** Skills the deployment provides on top of the bundled ones, without their content. */
  listProvided: skillProcedure.query(() => listBusinessSkillManifests()),

  listResources: skillResourceProcedure
    .input(z.object({ id: z.string(), includeContent: z.boolean().optional() }))
    .query(async ({ ctx, input }) => {
      const skill = await ctx.skillModel.findById(input.id);
      if (!skill) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });
      }

      if (!skill.resources) {
        return [];
      }

      return ctx.skillResourceService.listResources(
        skill.resources,
        input.includeContent,
        skill.zipFileHash,
      );
    }),

  readResource: skillResourceProcedure
    .input(
      z.object({
        id: z.string(),
        path: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const skill = await ctx.skillModel.findById(input.id);
      if (!skill) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });
      }

      if (!skill.resources || Object.keys(skill.resources).length === 0) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Skill has no resources' });
      }

      try {
        return await ctx.skillResourceService.readResource(skill.resources, input.path);
      } catch (error) {
        if (error instanceof SkillResourceError) {
          throw new TRPCError({ code: 'NOT_FOUND', message: error.message });
        }

        throw error;
      }
    }),

  search: skillProcedure.input(z.object({ query: z.string() })).query(async ({ ctx, input }) => {
    return ctx.skillModel.search(input.query);
  }),

  // ===== Update =====

  update: skillWriteProcedure.input(updateSkillSchema).mutation(async ({ ctx, input }) => {
    const target = await ctx.skillModel.findById(input.id);
    if (!target) throw new TRPCError({ code: 'NOT_FOUND', message: 'Skill not found' });
    assertWorkspaceRowManageable(ctx, target.userId, 'skill');

    const { id, content, manifest } = input;
    const droppedZips: string[] = [];
    const skill = await ctx.skillModel.update(
      id,
      {
        content,
        // Sync name/description from manifest to top-level fields
        description: manifest?.description,
        manifest: manifest as SkillManifest | undefined,
        name: manifest?.name,
      },
      { droppedZips },
    );
    await releaseSkillZips(
      { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
      droppedZips,
    );
    return skill;
  }),
});

export type AgentSkillsRouter = typeof agentSkillsRouter;
