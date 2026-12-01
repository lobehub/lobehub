import debug from 'debug';

import { BaseFirstUserContentProvider } from '../base/BaseFirstUserContentProvider';
import type { PipelineContext, ProcessorOptions } from '../types';

const log = debug('context-engine:provider:OnboardingContextInjector');

export interface OnboardingContext {
  /** User persona document content (markdown) */
  personaContent?: string | null;
  /** Formatted phase guidance from getOnboardingState */
  phaseGuidance: string;
  /** SOUL.md document content */
  soulContent?: string | null;
  /** Initial account profile fields, usually sourced from OAuth or profile sync */
  userInfo?: OnboardingUserInfo | null;
}

export interface OnboardingUserInfo {
  /** Best available display name candidate for address confirmation */
  displayName?: string;
  /** Account full name, if present */
  fullName?: string;
  /** Account username, if present */
  username?: string;
}

export interface OnboardingContextInjectorConfig {
  enabled?: boolean;
  onboardingContext?: OnboardingContext;
}

/**
 * Onboarding Context Injector (FirstUser position)
 * Injects the account-profile `<user_info>` hints before the first user message.
 * Only stable facts belong here so the prefix keeps its KV cache hits; per-turn
 * state (phase guidance, SOUL.md, persona) is owned by the synthetic
 * getOnboardingState result (see OnboardingSyntheticStateInjector).
 */
export class OnboardingContextInjector extends BaseFirstUserContentProvider {
  readonly name = 'OnboardingContextInjector';

  constructor(
    private config: OnboardingContextInjectorConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected buildContent(context: PipelineContext): string | null {
    if (!this.config.enabled || !this.config.onboardingContext?.phaseGuidance) {
      log('Disabled or no phaseGuidance configured, skipping injection');
      return null;
    }

    const alreadyInjected = context.messages.some(
      (message) =>
        typeof message.content === 'string' && message.content.includes('<onboarding_context>'),
    );

    if (alreadyInjected) {
      log('Onboarding context already injected, skipping');
      return null;
    }

    const userInfo = formatOnboardingUserInfo(this.config.onboardingContext.userInfo);
    if (!userInfo) {
      log('No account user info, skipping injection');
      return null;
    }

    return `<onboarding_context>\n${userInfo}\n</onboarding_context>`;
  }
}

export const formatOnboardingUserInfo = (userInfo?: OnboardingUserInfo | null): string | null => {
  if (!userInfo) return null;

  const normalizedUserInfo = {
    displayName: normalizeUserInfoField(userInfo.displayName),
    fullName: normalizeUserInfoField(userInfo.fullName),
    username: normalizeUserInfoField(userInfo.username),
  };

  const entries = Object.entries(normalizedUserInfo).filter(([, value]) => !!value);
  if (entries.length === 0) return null;

  const serialized = JSON.stringify(Object.fromEntries(entries)).replaceAll('<', '\\u003c');

  return [
    '<user_info>',
    'These account profile fields are unconfirmed. If a displayName is available, ask whether you may use it before saving it as fullName.',
    serialized,
    '</user_info>',
  ].join('\n');
};

const normalizeUserInfoField = (value?: string): string | undefined => {
  const trimmed = value?.trim();

  return trimmed || undefined;
};
