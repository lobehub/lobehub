import type * as BusinessConst from '@lobechat/business-const';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_FEATURE_FLAGS,
  evaluateFeatureFlag,
  FeatureFlagsSchema,
  type IFeatureFlags,
  mapFeatureFlagsEnvToState,
} from './schema';

const businessConst = vi.hoisted(() => ({ enabled: false }));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<typeof BusinessConst>()),
  // A getter so per-test mutation is observed by the already-imported schema module.
  get ENABLE_BUSINESS_FEATURES() {
    return businessConst.enabled;
  },
}));

afterEach(() => {
  businessConst.enabled = false;
});

describe('FeatureFlagsSchema', () => {
  /**
   * A published runtime-config snapshot may still hold a flag that was since removed;
   * it must neither fail validation nor reach the mapped client state.
   */
  it('drops unknown flags instead of failing validation', () => {
    const result = FeatureFlagsSchema.safeParse({ dashboard: true, some_removed_flag: ['user-1'] });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ dashboard: true });
  });

  /**
   * The Cloud snapshot still carries the retired `workspace` / `voice_dictation` /
   * `storage_overage` / `agent_gateway_mux_mobile` keys until they are deleted after deploy;
   * parsing it must keep every other flag instead of dropping the whole snapshot.
   */
  it('parses a snapshot that still holds the retired rollout flags', () => {
    const result = FeatureFlagsSchema.safeParse({
      agent_gateway_mux_mobile: true,
      dashboard: ['user-1'],
      storage_overage: true,
      voice_dictation: true,
      workspace: ['rollout:100', 'user-1'],
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ dashboard: ['user-1'] });
  });

  it('should validate correct feature flags with boolean values', () => {
    const result = FeatureFlagsSchema.safeParse({
      provider_settings: false,
      openai_api_key: true,
      openai_proxy_url: false,
      create_session: true,
      edit_agent: false,
      dalle: true,
      ai_image: true,
    });

    expect(result.success).toBe(true);
  });

  it('should validate correct feature flags with user ID arrays', () => {
    const result = FeatureFlagsSchema.safeParse({
      edit_agent: ['user-123', 'user-456'],
      create_session: ['user-789'],
      dalle: true,
      ai_image: false,
    });

    expect(result.success).toBe(true);
  });

  it('should validate mixed boolean and array values', () => {
    const result = FeatureFlagsSchema.safeParse({
      edit_agent: ['user-123'],
      create_session: true,
      dalle: false,
      knowledge_base: ['user-456', 'user-789'],
    });

    expect(result.success).toBe(true);
  });

  it('should validate workspace IDs configured for DevDock access', () => {
    const result = FeatureFlagsSchema.safeParse({
      dev_dock_workspaces: ['workspace-123', 'workspace-456'],
    });

    expect(result.success).toBe(true);
  });

  it('should keep both business tab keys of a published snapshot', () => {
    const result = FeatureFlagsSchema.safeParse({
      cloud_device_bundle: ['user-123', 'rollout:10'],
      cloud_device_bundle_workspaces: ['workspace-123'],
      artboard: true,
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      cloud_device_bundle: ['user-123', 'rollout:10'],
      cloud_device_bundle_workspaces: ['workspace-123'],
      artboard: true,
    });
  });

  it('should reject a boolean business tab workspace scope', () => {
    // Like dev_dock_workspaces: the whole snapshot is refused, so publishers must write a list.
    expect(FeatureFlagsSchema.safeParse({ cloud_device_bundle_workspaces: true }).success).toBe(
      false,
    );
  });

  it('should keep the subscription account rollout of a published snapshot', () => {
    for (const value of [true, false, ['user-123', 'rollout:10']]) {
      const result = FeatureFlagsSchema.safeParse({ subscription_account: value, artboard: true });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ subscription_account: value, artboard: true });
    }
  });

  it('should keep the workspace side of the subscription account rollout', () => {
    for (const value of [true, false, ['workspace-123', 'workspace-456']]) {
      const result = FeatureFlagsSchema.safeParse({
        subscription_account_workspaces: value,
        artboard: true,
      });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ subscription_account_workspaces: value, artboard: true });
    }
  });

  it('should keep the subscription account rollout off by default', () => {
    expect(DEFAULT_FEATURE_FLAGS.subscription_account).toBe(false);
    expect(DEFAULT_FEATURE_FLAGS.subscription_account_workspaces).toBe(false);
  });

  it('should keep the business tab off by default', () => {
    expect(DEFAULT_FEATURE_FLAGS.cloud_device_bundle).toBe(false);
  });

  it('should reject a boolean DevDock workspace scope', () => {
    const result = FeatureFlagsSchema.safeParse({
      dev_dock_workspaces: true,
    });

    expect(result.success).toBe(false);
  });

  it('should reject invalid feature flags with wrong types', () => {
    const result = FeatureFlagsSchema.safeParse({
      edit_agent: 'yes', // Invalid type, should be boolean or array
    });

    expect(result.success).toBe(false);
  });

  it('should reject invalid feature flags with non-string array elements', () => {
    const result = FeatureFlagsSchema.safeParse({
      edit_agent: [123, 456], // Invalid, array should contain strings
    });

    expect(result.success).toBe(false);
  });
});

describe('evaluateFeatureFlag', () => {
  it('should return true for boolean true value', () => {
    expect(evaluateFeatureFlag(true)).toBe(true);
    expect(evaluateFeatureFlag(true, 'user-123')).toBe(true);
  });

  it('should return false for boolean false value', () => {
    expect(evaluateFeatureFlag(false)).toBe(false);
    expect(evaluateFeatureFlag(false, 'user-123')).toBe(false);
  });

  it('should return undefined for undefined value', () => {
    expect(evaluateFeatureFlag(undefined)).toBe(undefined);
    expect(evaluateFeatureFlag(undefined, 'user-123')).toBe(undefined);
  });

  it('should return true if user ID is in the allowlist', () => {
    const allowlist = ['user-123', 'user-456'];
    expect(evaluateFeatureFlag(allowlist, 'user-123')).toBe(true);
    expect(evaluateFeatureFlag(allowlist, 'user-456')).toBe(true);
  });

  it('should return false if user ID is not in the allowlist', () => {
    const allowlist = ['user-123', 'user-456'];
    expect(evaluateFeatureFlag(allowlist, 'user-789')).toBe(false);
  });

  it('should return false if no user ID provided with array value', () => {
    const allowlist = ['user-123', 'user-456'];
    expect(evaluateFeatureFlag(allowlist)).toBe(false);
    expect(evaluateFeatureFlag(allowlist, undefined)).toBe(false);
  });

  it('should handle empty array', () => {
    expect(evaluateFeatureFlag([], 'user-123')).toBe(false);
    expect(evaluateFeatureFlag([])).toBe(false);
  });

  describe('percentage rollout token', () => {
    const userIds = Array.from({ length: 10_000 }, (_, i) => `user-${i}`);
    const enabledUsers = (value: string[], flagKey: string) =>
      userIds.filter((id) => evaluateFeatureFlag(value, id, flagKey));

    it('buckets users by FNV-1a of "flagKey:userId" modulo 100', () => {
      // FNV-1a("channel:user-1") = 4173342739 → bucket 39, derived outside the codebase
      expect(evaluateFeatureFlag(['rollout:39'], 'user-1', 'channel')).toBe(false);
      expect(evaluateFeatureFlag(['rollout:40'], 'user-1', 'channel')).toBe(true);
    });

    it('enables roughly the configured share of users', () => {
      const share = enabledUsers(['rollout:10'], 'channel').length / userIds.length;

      expect(share).toBeGreaterThan(0.08);
      expect(share).toBeLessThan(0.12);
    });

    it('keeps every enabled user enabled when the percentage grows', () => {
      const atTen = enabledUsers(['rollout:10'], 'channel');
      const atTwenty = new Set(enabledUsers(['rollout:20'], 'channel'));

      expect(atTen.every((id) => atTwenty.has(id))).toBe(true);
    });

    it('picks a different population for each flag key', () => {
      const channelUsers = new Set(enabledUsers(['rollout:10'], 'channel'));
      const overlap = enabledUsers(['rollout:10'], 'dashboard').filter((id) =>
        channelUsers.has(id),
      );

      expect(overlap.length).toBeLessThan(channelUsers.size / 2);
    });

    it('enables nobody at 0% and everybody at 100%', () => {
      expect(enabledUsers(['rollout:0'], 'channel')).toHaveLength(0);
      expect(enabledUsers(['rollout:100'], 'channel')).toHaveLength(userIds.length);
    });

    it('still enables allowlisted users outside the rollout bucket', () => {
      expect(evaluateFeatureFlag(['rollout:0', 'user-1'], 'user-1', 'channel')).toBe(true);
    });

    it('ignores malformed rollout tokens', () => {
      for (const token of [
        'rollout:abc',
        'rollout:150',
        'rollout:-5',
        'rollout:10.5',
        'rollout:',
      ]) {
        expect(enabledUsers([token], 'channel')).toHaveLength(0);
      }
    });

    it('does not treat the token as a user id', () => {
      expect(evaluateFeatureFlag(['rollout:0'], 'rollout:0', 'channel')).toBe(false);
    });

    it('returns false for anonymous callers', () => {
      expect(evaluateFeatureFlag(['rollout:100'], undefined, 'channel')).toBe(false);
    });
  });
});

describe('mapFeatureFlagsEnvToState', () => {
  it('should map the default feature flags', () => {
    const mappedState = mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS);

    expect(mappedState.enableAuthCaptcha).toBe(true);
    expect(mappedState).not.toHaveProperty('enableStorageOverage');
    expect(mappedState.enableOnboardingV2).toBe(false);
  });

  it('should map the onboarding v2 allowlist flag by user ID', () => {
    const config = {
      onboarding_v2: ['user-123'],
    };

    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableOnboardingV2).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableOnboardingV2).toBe(false);
    expect(mapFeatureFlagsEnvToState(config).enableOnboardingV2).toBe(false);
  });

  /**
   * Released LobeHub Mobile clients still read these from `serverFeatureFlags`; they must keep
   * getting what Cloud served while the flags were rolled out (`true`), and self-hosted
   * deployments what they got by default (`false`), whatever the retired Redis keys say.
   */
  it('emits the deprecated mobile compatibility fields from the business-feature gate', () => {
    // The retired keys are no longer part of IFeatureFlags; feed them like a stale snapshot would.
    const retiredOff = {
      agent_gateway_mux_mobile: false,
      voice_dictation: false,
      workspace: false,
    } as IFeatureFlags;
    const retiredOn = {
      agent_gateway_mux_mobile: true,
      voice_dictation: true,
      workspace: true,
    } as IFeatureFlags;

    businessConst.enabled = true;
    expect(mapFeatureFlagsEnvToState(retiredOff, 'user-1')).toMatchObject({
      enableGatewayMuxMobile: true,
      enableVoiceDictation: true,
      enableWorkspace: true,
    });

    businessConst.enabled = false;
    expect(mapFeatureFlagsEnvToState(retiredOn, 'user-1')).toMatchObject({
      enableGatewayMuxMobile: false,
      enableVoiceDictation: false,
      enableWorkspace: false,
    });
  });

  it('should map DevDock access only for allowlisted user IDs', () => {
    const config = {
      dev_dock: ['developer-123'],
    };

    expect(mapFeatureFlagsEnvToState(config, 'developer-123').enableDevDock).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableDevDock).toBe(false);
    expect(mapFeatureFlagsEnvToState(config).enableDevDock).toBe(false);
  });

  it.each([true, false])(
    'should report retired rollouts by deployment (%s) for released clients that still read them',
    (enabled) => {
      businessConst.enabled = enabled;
      const state = mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1');

      expect(state.enableAgentShare).toBe(enabled);
      expect(state.enableManagedCloudDevice).toBe(enabled);
    },
  );

  it('should drop a retired flag a published snapshot still holds', () => {
    const result = FeatureFlagsSchema.safeParse({ agent_share: true, artboard: true });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ artboard: true });
  });

  it('should always report the new tiers as on for released clients that still read the flag', () => {
    expect(mapFeatureFlagsEnvToState({}, 'user-1').enableNewTierPlans).toBe(true);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS).enableNewTierPlans).toBe(true);
  });

  it('should keep the mobile sandbox grant off by default and out of the client state', () => {
    expect(DEFAULT_FEATURE_FLAGS.mobile_sandbox_grant).toBe(false);
    expect(FeatureFlagsSchema.parse({ mobile_sandbox_grant: ['tester-123'] })).toEqual({
      mobile_sandbox_grant: ['tester-123'],
    });
    expect(
      mapFeatureFlagsEnvToState({ mobile_sandbox_grant: ['tester-123'] }, 'tester-123'),
    ).toEqual(mapFeatureFlagsEnvToState({}, 'tester-123'));
  });

  it('should keep the mobile purchase lock release off by default and out of the client state', () => {
    expect(DEFAULT_FEATURE_FLAGS.mobile_purchase_lock_release).toBe(false);
    expect(FeatureFlagsSchema.parse({ mobile_purchase_lock_release: ['tester-123'] })).toEqual({
      mobile_purchase_lock_release: ['tester-123'],
    });
    expect(FeatureFlagsSchema.parse({ mobile_purchase_lock_release: true })).toEqual({
      mobile_purchase_lock_release: true,
    });
    expect(mapFeatureFlagsEnvToState({ mobile_purchase_lock_release: true }, 'tester-123')).toEqual(
      mapFeatureFlagsEnvToState({}, 'tester-123'),
    );
  });

  it('should keep large documents off by default and enable them per user, rollout or globally', () => {
    expect(DEFAULT_FEATURE_FLAGS.large_document).toBe(false);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableLargeDocument).toBe(
      false,
    );
    expect(FeatureFlagsSchema.parse({ large_document: ['user-123', 'rollout:10'] })).toEqual({
      large_document: ['user-123', 'rollout:10'],
    });

    expect(mapFeatureFlagsEnvToState({ large_document: true }).enableLargeDocument).toBe(true);

    const config = { large_document: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableLargeDocument).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableLargeDocument).toBe(false);
    expect(mapFeatureFlagsEnvToState(config).enableLargeDocument).toBe(false);

    expect(
      mapFeatureFlagsEnvToState({ large_document: ['rollout:100'] }, 'user-789')
        .enableLargeDocument,
    ).toBe(true);
    expect(
      mapFeatureFlagsEnvToState({ large_document: ['rollout:0'] }, 'user-789').enableLargeDocument,
    ).toBe(false);
  });

  it('should keep lobe_pet off by default and enable it per user, rollout or globally', () => {
    expect(DEFAULT_FEATURE_FLAGS.lobe_pet).toBe(false);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableLobePet).toBe(false);
    expect(FeatureFlagsSchema.parse({ lobe_pet: ['user-123', 'rollout:10'] })).toEqual({
      lobe_pet: ['user-123', 'rollout:10'],
    });

    expect(mapFeatureFlagsEnvToState({ lobe_pet: true }).enableLobePet).toBe(true);

    const config = { lobe_pet: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableLobePet).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableLobePet).toBe(false);
    expect(mapFeatureFlagsEnvToState(config).enableLobePet).toBe(false);

    expect(mapFeatureFlagsEnvToState({ lobe_pet: ['rollout:100'] }, 'user-789').enableLobePet).toBe(
      true,
    );
    expect(mapFeatureFlagsEnvToState({ lobe_pet: ['rollout:0'] }, 'user-789').enableLobePet).toBe(
      false,
    );
  });

  it('should keep advanced security off by default and enable it for listed users', () => {
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableAdvancedSecurity).toBe(
      false,
    );

    const config = { advanced_security: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableAdvancedSecurity).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableAdvancedSecurity).toBe(false);
  });

  it('should keep topic previews off by default and enable them for listed users', () => {
    expect(DEFAULT_FEATURE_FLAGS.topic_preview).toBe(false);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableTopicPreview).toBe(
      false,
    );

    const config = { topic_preview: ['user-123'] };

    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableTopicPreview).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableTopicPreview).toBe(false);
  });

  it('should keep dashboards off by default and enable them per user or globally', () => {
    expect(DEFAULT_FEATURE_FLAGS.dashboard).toBe(false);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableDashboard).toBe(false);

    expect(mapFeatureFlagsEnvToState({ dashboard: true }).enableDashboard).toBe(true);

    const config = { dashboard: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableDashboard).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableDashboard).toBe(false);
    expect(mapFeatureFlagsEnvToState(config).enableDashboard).toBe(false);
  });

  it('should always report MCP Apps as on for released clients that still read the flag', () => {
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS).enableMcpApps).toBe(true);

    // A value published before the flag was retired no longer decides anything
    const stale = FeatureFlagsSchema.parse({ mcp_apps: ['user-123'] });
    expect(stale).toEqual({});
    expect(mapFeatureFlagsEnvToState(stale, 'user-456').enableMcpApps).toBe(true);
  });

  it('should keep the artboard off outside development and enable it per user or globally', () => {
    expect(DEFAULT_FEATURE_FLAGS.artboard).toBe(false);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableArtboard).toBe(false);

    expect(mapFeatureFlagsEnvToState({ artboard: true }).enableArtboard).toBe(true);

    const config = { artboard: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableArtboard).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableArtboard).toBe(false);
  });

  it('should keep next message suggestions off outside development and enable them per user', () => {
    expect(
      mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableNextMessageSuggestion,
    ).toBe(false);

    const config = { next_message_suggestion: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableNextMessageSuggestion).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableNextMessageSuggestion).toBe(false);
  });

  it('should turn agent knowledge spaces on by default and still limit them per user', () => {
    expect(DEFAULT_FEATURE_FLAGS.agent_knowledge_space).toBe(true);
    expect(
      mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableAgentKnowledgeSpace,
    ).toBe(true);
    expect(
      mapFeatureFlagsEnvToState({ agent_knowledge_space: false }).enableAgentKnowledgeSpace,
    ).toBe(false);

    const config = { agent_knowledge_space: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableAgentKnowledgeSpace).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableAgentKnowledgeSpace).toBe(false);
  });

  it('should keep Channels off by default and enable them per user or globally', () => {
    expect(DEFAULT_FEATURE_FLAGS.channel).toBe(false);
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableChannels).toBe(false);

    expect(mapFeatureFlagsEnvToState({ channel: true }).enableChannels).toBe(true);

    const config = { channel: ['user-123'] };
    expect(mapFeatureFlagsEnvToState(config, 'user-123').enableChannels).toBe(true);
    expect(mapFeatureFlagsEnvToState(config, 'user-456').enableChannels).toBe(false);
    expect(mapFeatureFlagsEnvToState(config).enableChannels).toBe(false);
  });

  it('should correctly map boolean feature flags to state', () => {
    const config = {
      provider_settings: true,
      openai_api_key: true,
      openai_proxy_url: false,
      edit_agent: false,
      ai_image: true,
      check_updates: true,
      welcome_suggest: true,
      knowledge_base: false,
      rag_eval: true,
      auth_captcha: true,
      market: true,
      speech_to_text: true,
      changelog: false,
      cloud_promotion: true,
      commercial_hide_github: false,
      commercial_hide_docs: true,
    };

    const mappedState = mapFeatureFlagsEnvToState(config);

    expect(mappedState).toMatchObject({
      isAgentEditable: false,
      showProvider: true,
      showOpenAIApiKey: true,
      showOpenAIProxyUrl: false,
      showAiImage: true,
      showChangelog: false,
      enableCheckUpdates: true,
      showWelcomeSuggest: true,
      enableKnowledgeBase: false,
      enableRAGEval: true,
      enableAuthCaptcha: true,
      showMarket: true,
      enableSTT: true,
      showCloudPromotion: true,
      hideGitHub: false,
      hideDocs: true,
    });
  });

  it('should correctly evaluate user-specific flags with allowlist', () => {
    const userId = 'user-123';
    const config = {
      edit_agent: ['user-123', 'user-456'],
      auth_captcha: ['user-123'],
      create_session: ['user-789'],
      dalle: true,
      knowledge_base: ['user-123'],
    };

    const mappedState = mapFeatureFlagsEnvToState(config, userId);

    expect(mappedState.isAgentEditable).toBe(true); // user-123 is in allowlist
    expect(mappedState.enableAuthCaptcha).toBe(true); // user-123 is in allowlist
    expect(mappedState.enableKnowledgeBase).toBe(true); // user-123 is in allowlist
  });

  it('should return false for array flags when user ID is not in allowlist', () => {
    const userId = 'user-999';
    const config = {
      edit_agent: ['user-123', 'user-456'],
      create_session: ['user-789'],
      dalle: true,
    };

    const mappedState = mapFeatureFlagsEnvToState(config, userId);

    expect(mappedState.isAgentEditable).toBe(false);
  });

  it('should return false for array flags when no user ID provided', () => {
    const config = {
      edit_agent: ['user-123', 'user-456'],
      create_session: true,
    };

    const mappedState = mapFeatureFlagsEnvToState(config);
    expect(mappedState.isAgentEditable).toBe(false);
  });

  it('should handle mixed boolean and array values correctly', () => {
    const userId = 'user-123';
    const config = {
      edit_agent: ['user-123'],
      create_session: true,
      dalle: false,
      ai_image: ['user-456'],
      knowledge_base: ['user-123', 'user-789'],
      rag_eval: true,
    };

    const mappedState = mapFeatureFlagsEnvToState(config, userId);

    expect(mappedState.isAgentEditable).toBe(true);
    expect(mappedState.showAiImage).toBe(false);
    expect(mappedState.enableKnowledgeBase).toBe(true);
    expect(mappedState.enableRAGEval).toBe(true);
  });

  it('salts the rollout bucket with each flag key', () => {
    // user-1 lands in bucket 39 for channel and 74 for dashboard
    const config = { channel: ['rollout:40'], dashboard: ['rollout:40'] };
    const mappedState = mapFeatureFlagsEnvToState(config, 'user-1');

    expect(mappedState.enableChannels).toBe(true);
    expect(mappedState.enableDashboard).toBe(false);
  });

  describe('agent_runtime_slim_state', () => {
    it('is off by default', () => {
      expect(DEFAULT_FEATURE_FLAGS.agent_runtime_slim_state).toBe(false);
      expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'user-1').enableSlimAgentState).toBe(
        false,
      );
    });

    it('maps true and a user allowlist', () => {
      expect(
        mapFeatureFlagsEnvToState({ agent_runtime_slim_state: true }).enableSlimAgentState,
      ).toBe(true);

      const config = FeatureFlagsSchema.parse({ agent_runtime_slim_state: ['user-1'] });
      expect(mapFeatureFlagsEnvToState(config, 'user-1').enableSlimAgentState).toBe(true);
      expect(mapFeatureFlagsEnvToState(config, 'user-2').enableSlimAgentState).toBe(false);
    });
  });
});

describe('retired webhook flag', () => {
  it('always reports webhooks as on for released clients that still read the flag', () => {
    expect(mapFeatureFlagsEnvToState(DEFAULT_FEATURE_FLAGS, 'u1').enableWebhook).toBe(true);

    // A value published before the flag was retired no longer decides anything
    const stale = FeatureFlagsSchema.parse({ webhook: ['u1'] });
    expect(stale).toEqual({});
    expect(mapFeatureFlagsEnvToState(stale, 'u2').enableWebhook).toBe(true);
  });
});

describe('removed api_key_manage flag', () => {
  it('strips stale api_key_manage values from published config', () => {
    const stale = FeatureFlagsSchema.parse({ api_key_manage: false });
    expect(stale).toEqual({});
    expect(mapFeatureFlagsEnvToState(stale, 'u1')).not.toHaveProperty('showApiKeyManage');
  });
});
