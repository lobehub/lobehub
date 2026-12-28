import { builtinSkillManifests } from '@lobechat/builtin-skills/manifests';
import { builtinToolIdentifiers } from '@lobechat/builtin-tools/identifiers';
import { getConnectorCatalog } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import {
  type AgentPluginEntry,
  normalizeBuiltinToolIdentifier,
  parsePluginEntry,
} from '@lobechat/types';
import { MarketAPIError } from '@lobehub/market-sdk';
import debug from 'debug';
import pMap from 'p-map';
import { z } from 'zod';

import { AgentSkillModel } from '@/database/models/agentSkill';
import { loadBusinessConnectorSkills } from '@/server/services/businessConnectorSkills';
import { MarketService } from '@/server/services/market';

import { SkillImportError } from './errors';
import { SkillImporter } from './importer';

const log = debug('lobe-chat:service:skill-ensure');

const logEnsureFailure = (
  identifier: string,
  stage: 'lookup' | 'detail' | 'import',
  error: unknown,
) => {
  log('ensureFromMarket failed: %o', {
    identifier,
    stage,
    ...(error instanceof MarketAPIError && { status: error.status }),
    ...(error instanceof SkillImportError && { code: error.code }),
  });
};

export type EnsureMarketSkillResult =
  | { identifier: string; status: 'installed' | 'skipped' | 'notSkill' }
  | {
      identifier: string;
      message?: string;
      reason: 'conflict' | 'download' | 'unavailable';
      status: 'failed';
    };

export const ensureMarketSkillsInputSchema = z.object({
  identifiers: z
    .array(z.string())
    .transform((identifiers) => [...new Set(identifiers.map((id) => id.trim()).filter(Boolean))])
    .pipe(z.array(z.string()).max(50)),
});

const builtinIdentifiers = new Set([
  ...builtinToolIdentifiers,
  ...builtinSkillManifests.map((skill) => skill.identifier),
]);

let connectorCatalogIdentifiers: Set<string> | undefined;
const getConnectorCatalogIdentifiers = (): Set<string> => {
  connectorCatalogIdentifiers ??= new Set(
    getConnectorCatalog({ composio: true, lobehub: true }).map((item) =>
      item.type === 'lobehub' ? item.provider.id : item.serverType.identifier,
    ),
  );
  return connectorCatalogIdentifiers;
};

/**
 * Candidate identifiers in an agent's `plugins` that are neither builtin tools /
 * skills nor catalog connectors, and therefore may reference Market skills.
 */
export const collectMarketSkillCandidateIds = (
  plugins: readonly AgentPluginEntry[] | null | undefined,
): string[] => {
  if (!plugins || plugins.length === 0) return [];
  const connectors = getConnectorCatalogIdentifiers();
  const seen = new Set<string>();
  for (const entry of plugins) {
    if (!entry) continue;
    const trimmed = parsePluginEntry(entry).identifier?.trim();
    if (!trimmed || builtinIdentifiers.has(trimmed) || connectors.has(trimmed)) continue;
    seen.add(trimmed);
  }
  return [...seen];
};

interface EnsureMarketSkillsDependencies {
  marketService: Pick<MarketService, 'getSkillDetail' | 'getSkillDownloadUrl'>;
  skillImporter: Pick<SkillImporter, 'importFromUrl'>;
  skillModel: Pick<AgentSkillModel, 'findByIdentifier'>;
}

/** The scope's record for `identifier` after a failed import; a failed lookup counts as none. */
const findAfterFailedImport = async (
  identifier: string,
  skillModel: EnsureMarketSkillsDependencies['skillModel'],
) => {
  try {
    return await skillModel.findByIdentifier(identifier);
  } catch (error) {
    logEnsureFailure(identifier, 'lookup', error);
    return undefined;
  }
};

/** Ensure dependencies without replacing any skill already in the caller's scope. */
export const ensureMarketSkills = async (
  identifiers: string[],
  { marketService, skillImporter, skillModel }: EnsureMarketSkillsDependencies,
): Promise<EnsureMarketSkillResult[]> => {
  // An agent's switch for one of these is an entry in its plugins. Answering
  // `notSkill` would make the client delete it, which turns the skill back on.
  let businessIds: Promise<Set<string>> | undefined;
  const isBusinessSkill = async (identifier: string) => {
    businessIds ??= loadBusinessConnectorSkills().then(
      (skills) => new Set(skills.map((skill) => skill.identifier)),
    );
    return (await businessIds).has(identifier);
  };

  return pMap(
    identifiers,
    async (identifier): Promise<EnsureMarketSkillResult> => {
      // Clients send the ids an agent saved, which may predate a tool's rename.
      if (builtinIdentifiers.has(normalizeBuiltinToolIdentifier(identifier)))
        return { identifier, status: 'skipped' };

      try {
        if (await isBusinessSkill(identifier)) return { identifier, status: 'skipped' };
        const existing = await skillModel.findByIdentifier(identifier);
        if (existing) {
          return existing.source === 'market'
            ? { identifier, status: 'installed' }
            : { identifier, reason: 'conflict', status: 'failed' };
        }
      } catch (error) {
        logEnsureFailure(identifier, 'lookup', error);
        return { identifier, reason: 'unavailable', status: 'failed' };
      }

      // Only a typed 404 from the detail endpoint proves this is not a skill.
      // Download 404s after a successful detail request remain install failures.
      try {
        await marketService.getSkillDetail(identifier);
      } catch (error) {
        logEnsureFailure(identifier, 'detail', error);
        return error instanceof MarketAPIError && error.status === 404
          ? { identifier, status: 'notSkill' }
          : { identifier, reason: 'unavailable', status: 'failed' };
      }

      try {
        await skillImporter.importFromUrl(
          { url: marketService.getSkillDownloadUrl(identifier) },
          { identifier, overwrite: false, source: 'market' },
        );
        return { identifier, status: 'installed' };
      } catch (error) {
        logEnsureFailure(identifier, 'import', error);

        // A concurrent request may have installed the same skill between our
        // lookup and the insert, which the per-scope unique constraint rejects.
        // Whatever the error was, the scope's current state decides the result.
        const raced = await findAfterFailedImport(identifier, skillModel);
        if (raced) {
          return raced.source === 'market'
            ? { identifier, status: 'installed' }
            : { identifier, reason: 'conflict', status: 'failed' };
        }

        return {
          identifier,
          reason:
            error instanceof SkillImportError && error.code === 'CONFLICT'
              ? 'conflict'
              : 'download',
          status: 'failed',
        };
      }
    },
    { concurrency: 4 },
  );
};

export interface EnsureAgentPluginMarketSkillsParams {
  db: LobeChatDatabase;
  deps?: EnsureMarketSkillsDependencies;
  plugins: readonly AgentPluginEntry[] | null | undefined;
  userId: string;
  workspaceId?: string;
}

/**
 * Best-effort server-side installation of Market skills referenced by a newly
 * created agent's `plugins`. Never throws: an agent creation succeeds even when
 * the Market is unreachable or an entry names a non-skill plugin.
 */
export const ensureAgentPluginMarketSkills = async ({
  db,
  deps,
  plugins,
  userId,
  workspaceId,
}: EnsureAgentPluginMarketSkillsParams): Promise<EnsureMarketSkillResult[]> => {
  try {
    const candidates = collectMarketSkillCandidateIds(plugins);
    if (candidates.length === 0) return [];

    const resolvedDeps = deps ?? {
      marketService: new MarketService({ userInfo: { userId } }),
      skillImporter: new SkillImporter(db, userId, workspaceId),
      skillModel: new AgentSkillModel(db, userId, workspaceId),
    };
    return await ensureMarketSkills(candidates, resolvedDeps);
  } catch (error) {
    console.error('[skill-ensure] Failed to ensure Market skills for agent plugins:', error);
    return [];
  }
};
