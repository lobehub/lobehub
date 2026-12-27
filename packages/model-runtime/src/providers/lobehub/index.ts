import { lobehubRouterRuntimeOptions } from '@lobechat/business-model-runtime';

import { createRouterRuntime } from '../../core/RouterRuntime';
import type { CreateRouterRuntimeOptions } from '../../core/RouterRuntime/createRuntime';
import type { RouterOptionItem } from '../../core/RouterRuntime/routerOptions';
import { isDeepSeekV4FamilyModel } from '../deepseek/modelId';

const { routers, ...runtimeOptions } = lobehubRouterRuntimeOptions as CreateRouterRuntimeOptions;

// DeepSeek calls a tool declared in the result of the call that activated it, so a run that
// activates tools keeps its cached prefix. LobeHub serves DeepSeek through relays, where the
// runtime would otherwise grow the top-level `tools` list; a channel can still set `off`.
const withToolResultAnchoring = (option: RouterOptionItem): RouterOptionItem => ({
  toolResultAnchoring: 'on',
  ...option,
});

// Whether an upstream behind a channel downloads image URLs is only known per channel, so
// images go inline until a channel sets `sendImagesAsBase64: false`.
const withInlineImages = (option: RouterOptionItem): RouterOptionItem => ({
  sendImagesAsBase64: true,
  ...option,
});

export const LobeHubAI = createRouterRuntime({
  ...runtimeOptions,
  routers: async (options, context) => {
    const instances = typeof routers === 'function' ? await routers(options, context) : routers;
    const withDefaults = isDeepSeekV4FamilyModel(context.model)
      ? (option: RouterOptionItem) => withToolResultAnchoring(withInlineImages(option))
      : withInlineImages;

    return instances.map((router) => ({
      ...router,
      options: Array.isArray(router.options)
        ? router.options.map(withDefaults)
        : withDefaults(router.options),
    }));
  },
});
