import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { ChatErrorType } from '@lobechat/types';
import debug from 'debug';
import { NextResponse } from 'next/server';

import { checkAuth } from '@/app/(backend)/middleware/auth';
import { withNoStore } from '@/app/(backend)/middleware/cacheControl';
import { AiProviderModel } from '@/database/models/aiProvider';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { createErrorResponse } from '@/utils/errorResponse';

const log = debug('lobe-server:models:pricing');

interface NewApiPricingKeyVaults {
  apiKey?: string;
  baseURL?: string;
}

const getProviderPricing = checkAuth(async (req, { params, userId, serverDB }) => {
  const provider = (await params).provider;

  if (!provider) {
    return createErrorResponse(ChatErrorType.BadRequest, {
      message: 'Provider is required.',
    });
  }

  try {
    // 1. Get user's provider configuration from database
    const aiProviderModel = new AiProviderModel(serverDB, userId);
    const providerConfig = await aiProviderModel.getAiProviderById(
      provider,
      KeyVaultsGateKeeper.getUserKeyVaults,
    );

    if (!providerConfig) {
      return createErrorResponse(ChatErrorType.ContentNotFound, {
        message: 'Provider configuration not found.',
      });
    }

    const keyVaults = (providerConfig.keyVaults || {}) as NewApiPricingKeyVaults;
    const baseURL = keyVaults.baseURL;
    const apiKey = keyVaults.apiKey;

    if (!baseURL) {
      return createErrorResponse(ChatErrorType.BadRequest, {
        message: 'Provider baseURL not configured.',
      });
    }

    // Remove trailing API version paths like /v1, /v1beta, etc.
    const cleanBaseURL = baseURL.replace(/\/v\d+[a-z]*\/?$/, '');
    const pricingUrl = `${cleanBaseURL}/api/pricing`;

    const headers: Record<string, string> = {
      Accept: 'application/json; charset=utf-8',
    };

    const fetchWithAuth = async (useAuth: boolean) => {
      const currentHeaders = { ...headers };
      if (useAuth && apiKey) {
        currentHeaders.Authorization = `Bearer ${apiKey}`;
      }
      return ssrfSafeFetch(pricingUrl, { headers: currentHeaders });
    };

    let res: Response;
    let usedAuth = true;
    try {
      res = await fetchWithAuth(true);
    } catch {
      usedAuth = false;
      res = await fetchWithAuth(false);
    }

    // Error bodies are never read; release their connections now rather than at GC.
    if (!res.ok && usedAuth) {
      await res.body?.cancel().catch(() => {});
      res = await fetchWithAuth(false);
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      // A 500 with a code, not a 502: the edge in front of the app replaces a
      // 502's body with its own error page.
      return createErrorResponse(ChatErrorType.InternalServerError, {
        code: 'UPSTREAM_ERROR',
        message: `Failed to fetch pricing from provider: ${res.statusText}`,
      });
    }

    const body = await res.json();
    return NextResponse.json(body);
  } catch (e) {
    log(`Route: [${provider}] pricing error: %O`, e);
    const error = e instanceof Error ? { message: e.message, name: e.name } : e;
    return createErrorResponse(ChatErrorType.InternalServerError, { error });
  }
});

// Pricing is fetched with the caller's provider credentials: never cache it.
export const GET = async (...args: Parameters<typeof getProviderPricing>) =>
  withNoStore(await getProviderPricing(...args));
