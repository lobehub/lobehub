import type { LobeRuntimeAI } from '../BaseAI';

export interface RuntimeItem {
  id: string;
  models?: string[] | (() => Promise<string[]>);
  runtime: LobeRuntimeAI;
}

export type { CreateRouterRuntimeOptions, UniformRuntime } from './createRuntime';
export { createRouterRuntime } from './createRuntime';
export type { RouteAttemptFinished, RouteAttemptResult } from './routeAttempt';
export type { RouterInstance, RouterOptionItem } from './routerOptions';
export { createChatRouteContext, selectRouteOptions } from './routeSelection';
