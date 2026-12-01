// @vitest-environment node
import type { AdminConsoleAiConfig, CompanyModel } from '@lobechat/types';
import type { LobeDefaultAiModelListItem } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COMPANY_PROVIDER_ID,
  invalidateCompanyProviderCache,
  loadServerModelsWithCompanyCatalog,
  toCompanyModelCard,
} from '@/business/server/companyProvider';

/**
 * The server model bank has no tellhow entry: those models are created by an
 * administrator at runtime. Server call sites resolve media capabilities by
 * looking the active model up in that bank, so the catalog has to be merged in
 * or a `vision`-capable model is treated as text-only and its images are
 * replaced with a placeholder.
 */

const mocks = vi.hoisted(() => ({
  loadModels: vi.fn(),
  readAiConfig: vi.fn(),
}));

vi.mock('@lobechat/business-model-bank/model-config', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@lobechat/business-model-bank/model-config',
  );

  return { ...actual, loadModels: mocks.loadModels };
});

const db = {} as never;

const noopGatekeeper = {
  decrypt: async () => ({ plaintext: 'sk-test' }),
};

const builtinDeepseek: LobeDefaultAiModelListItem = {
  abilities: { functionCall: true },
  id: 'deepseek-v4-pro',
  providerId: 'deepseek',
  type: 'chat',
};

const aiConfig = (
  models: CompanyModel[],
  overrides: Partial<AdminConsoleAiConfig> = {},
): AdminConsoleAiConfig =>
  ({
    apiKey: { ciphertext: 'cipher', last4: '9f45' },
    baseURL: 'https://tellhow.internal/v1',
    enabled: true,
    models,
    ...overrides,
  }) as AdminConsoleAiConfig;

const visionModel: CompanyModel = {
  capabilities: ['vision', 'reasoning', 'functionCall'],
  contextWindowTokens: 272_000,
  id: 'deepseek-flash-latest',
  name: 'deepseek-flash-latest',
  open: true,
  source: 'sync',
  type: 'chat',
};

const loadWith = (models: CompanyModel[]) =>
  loadServerModelsWithCompanyCatalog({
    db,
    gatekeeper: noopGatekeeper,
    reader: async () => aiConfig(models),
  });

beforeEach(() => {
  vi.clearAllMocks();
  invalidateCompanyProviderCache();
  mocks.loadModels.mockResolvedValue([builtinDeepseek]);
});

describe('toCompanyModelCard', () => {
  it('always returns an abilities object so lookups never read undefined', () => {
    expect(toCompanyModelCard({ ...visionModel, capabilities: undefined }).abilities).toEqual({});
  });

  it('maps the declared capabilities onto the card', () => {
    expect(toCompanyModelCard(visionModel)).toMatchObject({
      abilities: { functionCall: true, reasoning: true, vision: true },
      contextWindowTokens: 272_000,
      enabled: true,
      id: 'deepseek-flash-latest',
      providerId: COMPANY_PROVIDER_ID,
      type: 'chat',
    });
  });

  it('omits capabilities the catalog does not declare', () => {
    expect(
      toCompanyModelCard({ ...visionModel, capabilities: ['functionCall'] }).abilities,
    ).toEqual({ functionCall: true });
  });
});

describe('loadServerModelsWithCompanyCatalog', () => {
  it('merges the open catalog rows into the bundled bank', async () => {
    const models = await loadWith([visionModel]);

    expect(models.map((model) => `${model.providerId}/${model.id}`)).toEqual([
      'deepseek/deepseek-v4-pro',
      `${COMPANY_PROVIDER_ID}/deepseek-flash-latest`,
    ]);

    const tellhow = models.find((model) => model.providerId === COMPANY_PROVIDER_ID)!;
    expect(tellhow.abilities.vision).toBe(true);
  });

  it('hides closed catalog models', async () => {
    const models = await loadWith([visionModel, { ...visionModel, id: 'closed', open: false }]);

    expect(models.some((model) => model.id === 'closed')).toBe(false);
  });

  it('returns the bundled bank untouched when the service is not configured', async () => {
    const models = await loadServerModelsWithCompanyCatalog({
      db,
      reader: async () => aiConfig([visionModel], { enabled: false }),
    });

    expect(models).toEqual([builtinDeepseek]);
  });

  it('lets the catalog win over a bundled row with the same key', async () => {
    mocks.loadModels.mockResolvedValue([
      {
        ...builtinDeepseek,
        abilities: {},
        id: 'deepseek-flash-latest',
        providerId: COMPANY_PROVIDER_ID,
      },
    ]);

    const models = await loadWith([visionModel]);

    expect(models).toHaveLength(1);
    expect(models[0].abilities.vision).toBe(true);
  });

  it('survives an unreadable config instead of throwing', async () => {
    const models = await loadServerModelsWithCompanyCatalog({
      db,
      reader: async () => {
        throw new Error('settings table unavailable');
      },
    });

    expect(models).toEqual([builtinDeepseek]);
  });
});
